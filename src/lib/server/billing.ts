import Stripe from 'stripe';
import * as env from '$app/env/private';
import { db, nowSec } from './db';
import { stripeConfig } from './env';
import type { Plan } from './entitlement';

/**
 * Stripe サブスクリプション。
 *
 * users.plan は「解決済みの権限」で、webhook が subscription_status から更新する。
 * 権限判定のたびに Stripe を叩かないための設計で、Stripe が落ちていても
 * 既存ユーザーの稼働表生成は止まらない。
 */

let client: Stripe | null = null;

/** E2E ではスタブサーバーへ向ける（STRIPE_API_BASE）。未設定なら本物の api.stripe.com。 */
function apiOverride(): Stripe.StripeConfig | undefined {
	const base = env.STRIPE_API_BASE?.trim();
	if (!base) return undefined;

	const url = new URL(base);
	return {
		host: url.hostname,
		port: Number(url.port) || (url.protocol === 'https:' ? 443 : 80),
		protocol: url.protocol === 'https:' ? 'https' : 'http'
	};
}

export function stripe(): Stripe {
	if (client) return client;
	client = new Stripe(stripeConfig().secretKey, apiOverride());
	return client;
}

export interface BillingState {
	plan: Plan;
	status: string | null;
	currentPeriodEnd: number | null;
	cancelAtPeriodEnd: boolean;
	hasCustomer: boolean;
}

export function getBillingState(userId: string): BillingState {
	const row = db()
		.prepare(
			`SELECT plan, subscription_status, current_period_end, cancel_at_period_end, stripe_customer_id
			 FROM users WHERE id = ?`
		)
		.get(userId) as
		| {
				plan: string;
				subscription_status: string | null;
				current_period_end: number | null;
				cancel_at_period_end: number;
				stripe_customer_id: string | null;
		  }
		| null;

	return {
		plan: row?.plan === 'pro' ? 'pro' : 'free',
		status: row?.subscription_status ?? null,
		currentPeriodEnd: row?.current_period_end ?? null,
		cancelAtPeriodEnd: Boolean(row?.cancel_at_period_end),
		hasCustomer: Boolean(row?.stripe_customer_id)
	};
}

/** Stripe Customer を用意する。既にあれば再利用する。 */
async function ensureCustomer(userId: string, email: string | null): Promise<string> {
	const row = db().prepare('SELECT stripe_customer_id FROM users WHERE id = ?').get(userId) as
		| { stripe_customer_id: string | null }
		| null;
	if (row?.stripe_customer_id) return row.stripe_customer_id;

	const customer = await stripe().customers.create({
		email: email ?? undefined,
		metadata: { worklog_user_id: userId }
	});
	db().prepare('UPDATE users SET stripe_customer_id = ? WHERE id = ?').run(customer.id, userId);
	return customer.id;
}

export async function createCheckoutUrl(
	userId: string,
	email: string | null,
	origin: string,
	returnTo?: string
): Promise<string> {
	const { priceId } = stripeConfig();
	const customerId = await ensureCustomer(userId, email);

	const success = new URL('/billing/return', origin);
	if (returnTo) success.searchParams.set('next', returnTo);

	const session = await stripe().checkout.sessions.create({
		mode: 'subscription',
		customer: customerId,
		line_items: [{ price: priceId, quantity: 1 }],
		success_url: `${success.toString()}${success.search ? '&' : '?'}session_id={CHECKOUT_SESSION_ID}`,
		cancel_url: `${origin}/pricing?canceled=1`,
		client_reference_id: userId,
		subscription_data: { metadata: { worklog_user_id: userId } },
		allow_promotion_codes: true,
		// 100% 割引のクーポンで無償提供する場合にカード登録を求めない。
		// 通常の申し込みでは請求額が出るので、これまで通りカードを聞く。
		payment_method_collection: 'if_required',
		// 日本の消費税を Stripe 側で自動計算させる(Tax の設定が前提)
		automatic_tax: { enabled: true },
		// automatic_tax は税率を決めるのに顧客の住所を要求する。既存の Customer を
		// 渡していると「住所が無い」で Checkout の作成自体が 500 になるので、
		// Checkout で入力された住所を顧客へ書き戻す。
		//   Automatic tax calculation in Checkout requires a valid address on the Customer.
		// name も一緒に保存しておく（請求書に出る）。
		customer_update: { address: 'auto', name: 'auto' },
		billing_address_collection: 'required'
	});

	if (!session.url) throw new Error('Stripe の決済ページを作成できませんでした。');
	return session.url;
}

/** 解約・支払い方法変更はすべて Stripe の Customer Portal に任せる(自前で作らない)。 */
export async function createPortalUrl(userId: string, origin: string): Promise<string> {
	const row = db().prepare('SELECT stripe_customer_id FROM users WHERE id = ?').get(userId) as
		| { stripe_customer_id: string | null }
		| null;
	if (!row?.stripe_customer_id) throw new Error('Stripe の顧客情報がありません。');

	const session = await stripe().billingPortal.sessions.create({
		customer: row.stripe_customer_id,
		// 戻ってきたら Stripe から引き直す。解約直後の表示が古いままになるのを防ぐ。
		return_url: `${origin}/account?refresh=1`
	});
	return session.url;
}

/** Pro とみなすサブスクリプション状態。past_due は猶予として通す。 */
const ACTIVE_STATUSES = new Set(['active', 'trialing', 'past_due']);

function applySubscription(sub: Stripe.Subscription): void {
	const userId =
		sub.metadata?.worklog_user_id ??
		lookupUserByCustomer(typeof sub.customer === 'string' ? sub.customer : sub.customer?.id);
	if (!userId) return;

	const plan: Plan = ACTIVE_STATUSES.has(sub.status) ? 'pro' : 'free';

	/*
	 * 解約予定の判定は cancel_at_period_end だけを見てはいけない。
	 *
	 * 実際の Stripe（2026-07 時点）は、請求ポータルからの期末解約で
	 *   cancel_at_period_end: false
	 *   cancel_at: 1788153574   ← 解約予定日
	 *   canceled_at: 1785475228 ← 解約を押した時刻
	 * を返してくる。cancel_at_period_end しか見ていないと解約に気づけず、
	 * 期末まで「有効・次回請求日」を出し続ける。
	 * current_period_end が items 側へ移ったのと同じ流れで、cancel_at が正になっている。
	 */
	const cancelAt = sub.cancel_at ?? null;
	const cancelling = Boolean(sub.cancel_at_period_end) || cancelAt !== null;

	// 解約予定があるなら、利用者が知りたいのは「いつまで使えるか」= cancel_at
	// (current_period_end は items 側に入る。API バージョンにより top-level が無い)
	const periodEnd = cancelAt ?? sub.items?.data?.[0]?.current_period_end ?? null;

	db()
		.prepare(
			`UPDATE users
			 SET plan = ?, plan_updated_at = ?, stripe_subscription_id = ?,
			     subscription_status = ?, current_period_end = ?, cancel_at_period_end = ?
			 WHERE id = ?`
		)
		.run(
			plan,
			nowSec(),
			sub.id,
			sub.status,
			periodEnd,
			cancelling ? 1 : 0,
			userId
		);
}

function lookupUserByCustomer(customerId: string | undefined): string | null {
	if (!customerId) return null;
	const row = db().prepare('SELECT id FROM users WHERE stripe_customer_id = ?').get(customerId) as
		| { id: string }
		| null;
	return row?.id ?? null;
}

/** 処理済みなら true。Stripe は webhook を再送するので冪等にする。 */
function alreadyProcessed(eventId: string, type: string): boolean {
	const existing = db().prepare('SELECT 1 AS hit FROM processed_webhooks WHERE id = ?').get(eventId);
	if (existing) return true;
	db()
		.prepare('INSERT INTO processed_webhooks (id, type, created_at) VALUES (?, ?, ?)')
		.run(eventId, type, nowSec());
	return false;
}

export async function handleWebhook(rawBody: string, signature: string): Promise<string> {
	const { webhookSecret } = stripeConfig();
	const event = await stripe().webhooks.constructEventAsync(rawBody, signature, webhookSecret);

	if (alreadyProcessed(event.id, event.type)) return `skipped (duplicate): ${event.type}`;

	switch (event.type) {
		case 'checkout.session.completed': {
			const session = event.data.object;
			if (session.subscription) {
				const subId =
					typeof session.subscription === 'string' ? session.subscription : session.subscription.id;
				applySubscription(await stripe().subscriptions.retrieve(subId));
			}
			break;
		}

		case 'customer.subscription.created':
		case 'customer.subscription.updated':
		case 'customer.subscription.deleted':
			applySubscription(event.data.object);
			break;

		default:
			return `ignored: ${event.type}`;
	}

	return `handled: ${event.type}`;
}

/**
 * 請求ポータルから戻った直後も webhook がまだ届いていないことがある。
 *
 * Checkout と違って戻り先に session_id が付かないので、保存済みの subscription id で引き直す。
 * これが無いと、解約した直後に「状態: 有効 / 次回請求日」が出たままになる
 * （数十秒後には webhook で直るが、ユーザーが見ているのはまさにその瞬間）。
 */
export async function refreshSubscription(userId: string): Promise<void> {
	const row = db().prepare('SELECT stripe_subscription_id FROM users WHERE id = ?').get(userId) as
		| { stripe_subscription_id: string | null }
		| null;
	if (!row?.stripe_subscription_id) return;

	applySubscription(await stripe().subscriptions.retrieve(row.stripe_subscription_id));
}

/**
 * Checkout から戻った直後は webhook がまだ届いていないことがある。
 * その場合だけ Stripe に直接問い合わせて反映する(画面が「まだ Free」に見えるのを防ぐ)。
 */
export async function syncFromCheckoutSession(sessionId: string): Promise<void> {
	const session = await stripe().checkout.sessions.retrieve(sessionId, {
		expand: ['subscription']
	});
	const sub = session.subscription;
	if (sub && typeof sub !== 'string') applySubscription(sub);
}
