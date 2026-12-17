import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import Stripe from 'stripe';
import {
	Client,
	startApp,
	startStripeStub,
	stripeSubscription,
	STRIPE_CUSTOMER,
	STRIPE_SUBSCRIPTION,
	text,
	type App,
	type StripeSubscriptionState
} from './helpers';

/**
 * 課金経路の検証。金が動くので、実際の Stripe を待たずに自動で潰しておく。
 *
 * webhook の署名は SDK の generateTestHeaderString で作れるのでネットワークは不要。
 * Checkout / Portal / subscription 取得だけスタブへ向ける（STRIPE_API_BASE）。
 */

const E2E_SECRET = 'e2e-secret';
const WEBHOOK_SECRET = 'whsec_e2e_test_secret';
const CHECKOUT_URL = 'https://checkout.example/pay';

// スタブが返す subscription の状態。テストごとに差し替える。
let subState: StripeSubscriptionState = { status: 'active' };

let app: App;
let stripeStub: ReturnType<typeof startStripeStub>;
let c: Client;
let userId: string;

const stripe = new Stripe('sk_test_e2e');

/** 署名付きで webhook を投げる。 */
async function sendWebhook(type: string, object: unknown) {
	const payload = JSON.stringify({
		id: `evt_${type}_${Math.floor(performance.now())}`,
		object: 'event',
		type,
		data: { object }
	});
	// bun では SubtleCryptoProvider になるため同期版は使えない
	const signature = await stripe.webhooks.generateTestHeaderStringAsync({
		payload,
		secret: WEBHOOK_SECRET
	});

	const res = await fetch(`${app.origin}/billing/webhook`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', 'stripe-signature': signature },
		body: payload
	});
	return { status: res.status, body: await res.text() };
}

const planOf = (id: string) => {
	const db = new Database(app.dbPath, { readonly: true });
	const row = db
		.prepare('SELECT plan, subscription_status, cancel_at_period_end FROM users WHERE id = ?')
		.get(id) as { plan: string; subscription_status: string | null; cancel_at_period_end: number };
	db.close();
	return row;
};

beforeAll(async () => {
	stripeStub = startStripeStub(() => subState);
	app = await startApp({
		E2E_LOGIN_SECRET: E2E_SECRET,
		STRIPE_SECRET_KEY: 'sk_test_e2e',
		STRIPE_PRICE_ID: 'price_e2e',
		STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
		STRIPE_API_BASE: stripeStub.url
	});

	c = new Client(app.origin);
	await c.post('/auth/e2e', { secret: E2E_SECRET, email: 'billing@example.com' });

	const db = new Database(app.dbPath, { readonly: true });
	userId = (
		db.prepare("SELECT user_id FROM identities WHERE email = 'billing@example.com'").get() as {
			user_id: string;
		}
	).user_id;
	db.close();
}, 120_000);

afterAll(() => {
	app?.close();
	stripeStub?.close();
});

describe('webhook', () => {
	it('署名が無ければ 400（Stripe に再送させないため 500 にしない）', async () => {
		const res = await fetch(`${app.origin}/billing/webhook`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: '{}'
		});
		expect(res.status).toBe(400);
	});

	it('署名が不正なら 400', async () => {
		const res = await fetch(`${app.origin}/billing/webhook`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', 'stripe-signature': 't=1,v1=deadbeef' },
			body: '{"type":"customer.subscription.updated"}'
		});
		expect(res.status).toBe(400);
	});

	it('subscription.created で Pro になる', async () => {
		const res = await sendWebhook(
			'customer.subscription.created',
			stripeSubscription({ status: 'active', userId })
		);

		expect(res.status).toBe(200);
		expect(planOf(userId).plan).toBe('pro');
		expect(planOf(userId).subscription_status).toBe('active');
	});

	it('同じイベントを再送しても二重処理しない（冪等性）', async () => {
		const payload = JSON.stringify({
			id: 'evt_duplicate_check',
			object: 'event',
			type: 'customer.subscription.updated',
			data: { object: stripeSubscription({ status: 'active', userId }) }
		});
		const signature = await stripe.webhooks.generateTestHeaderStringAsync({
			payload,
			secret: WEBHOOK_SECRET
		});
		const post = () =>
			fetch(`${app.origin}/billing/webhook`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json', 'stripe-signature': signature },
				body: payload
			}).then((r) => r.json() as Promise<{ result: string }>);

		expect((await post()).result).toContain('handled');
		expect((await post()).result).toContain('duplicate');
	});

	it('解約予定は Pro のまま cancel_at_period_end が立つ', async () => {
		await sendWebhook(
			'customer.subscription.updated',
			stripeSubscription({ status: 'active', cancelAtPeriodEnd: true, userId })
		);

		expect(planOf(userId).plan).toBe('pro');
		expect(planOf(userId).cancel_at_period_end).toBe(1);
	});

	it('past_due は猶予として Pro を維持する', async () => {
		await sendWebhook(
			'customer.subscription.updated',
			stripeSubscription({ status: 'past_due', userId })
		);
		expect(planOf(userId).plan).toBe('pro');
	});

	it('canceled / unpaid は Free に落ちる', async () => {
		await sendWebhook(
			'customer.subscription.updated',
			stripeSubscription({ status: 'canceled', userId })
		);
		expect(planOf(userId).plan).toBe('free');

		await sendWebhook(
			'customer.subscription.deleted',
			stripeSubscription({ status: 'canceled', userId })
		);
		expect(planOf(userId).plan).toBe('free');
	});

	it('metadata が無くても customer id からユーザーを引ける', async () => {
		// Stripe 側で metadata が落ちたケース。customer は checkout で保存済み。
		const db = new Database(app.dbPath);
		db.prepare('UPDATE users SET stripe_customer_id = ? WHERE id = ?').run(STRIPE_CUSTOMER, userId);
		db.close();

		await sendWebhook('customer.subscription.updated', stripeSubscription({ status: 'active' }));
		expect(planOf(userId).plan).toBe('pro');
	});

	it('知らないイベントは無視する', async () => {
		const res = await sendWebhook('invoice.paid', { id: 'in_e2e' });

		expect(res.status).toBe(200);
		expect(res.body).toContain('ignored');
	});

	it('checkout.session.completed は subscription を取得して反映する', async () => {
		// いったん Free に戻してから
		const db = new Database(app.dbPath);
		db.prepare("UPDATE users SET plan = 'free' WHERE id = ?").run(userId);
		db.close();

		subState = { status: 'active', userId };
		const res = await sendWebhook('checkout.session.completed', {
			id: 'cs_e2e',
			object: 'checkout.session',
			subscription: STRIPE_SUBSCRIPTION
		});

		expect(res.status).toBe(200);
		expect(planOf(userId).plan).toBe('pro');
	});
});

describe('Checkout と請求ポータル', () => {
	it('Checkout は Stripe の決済ページへリダイレクトする', async () => {
		const res = await c.post('/billing/checkout', { next: '/reports/2026-06' });

		expect(res.status).toBe(303);
		expect(res.location).toBe(CHECKOUT_URL);

		// Customer が保存されている（次回は再利用される）
		const db = new Database(app.dbPath, { readonly: true });
		const row = db.prepare('SELECT stripe_customer_id FROM users WHERE id = ?').get(userId) as {
			stripe_customer_id: string;
		};
		db.close();
		expect(row.stripe_customer_id).toBe(STRIPE_CUSTOMER);
	});

	it('ボディが無い POST でも 500 にならない', async () => {
		const res = await fetch(`${app.origin}/billing/checkout`, {
			method: 'POST',
			headers: { Origin: app.origin },
			redirect: 'manual'
		});
		expect(res.status).toBe(303);
	});

	it('請求ポータルへリダイレクトする', async () => {
		const res = await c.post('/billing/portal');

		expect(res.status).toBe(303);
		expect(res.location).toBe('https://portal.example/manage');
	});

	it('Checkout からの復帰で webhook 未着でも反映される', async () => {
		const db = new Database(app.dbPath);
		db.prepare("UPDATE users SET plan = 'free' WHERE id = ?").run(userId);
		db.close();

		subState = { status: 'active', userId };
		const res = await c.get('/billing/return?session_id=cs_e2e&next=/account');

		expect(res.status).toBe(303);
		expect(res.location).toBe('/account');
		expect(planOf(userId).plan).toBe('pro'); // 保険の同期が効いている
	});

	it('cancel_at だけで解約予定を検出する（実際の Stripe の返し方）', async () => {
		// 実際の Stripe は期末解約で cancel_at_period_end を立てず cancel_at に日時を入れる。
		// これを取りこぼすと、期末まで「有効・次回請求日」を出し続けることになる。
		const db = new Database(app.dbPath);
		db.prepare('UPDATE users SET cancel_at_period_end = 0 WHERE id = ?').run(userId);
		db.close();

		const cancelAt = 1788153574; // 2026-08-31
		subState = { status: 'active', cancelAtPeriodEnd: false, cancelAt, userId };

		const body = text((await c.get('/account?refresh=1')).html);
		expect(body).toContain('利用終了日');
		expect(body).not.toContain('次回請求日');

		const row = planOf(userId);
		expect(row.cancel_at_period_end).toBe(1);
		expect(row.plan).toBe('pro'); // 期末までは Pro のまま
	});

	it('請求ポータルからの復帰で解約予定がすぐ反映される', async () => {
		// 解約直後は webhook がまだ届いていない。DB には「有効・解約予定なし」が残っている状態を作る。
		const db = new Database(app.dbPath);
		db.prepare('UPDATE users SET cancel_at_period_end = 0 WHERE id = ?').run(userId);
		db.close();

		// Stripe 側では解約予定が立っている
		subState = { status: 'active', cancelAtPeriodEnd: true, userId };

		// ?refresh=1 が付いていなければ古いまま（＝以前の挙動）
		expect(text((await c.get('/account')).html)).toContain('次回請求日');

		// ポータルの戻り先には ?refresh=1 が付く
		const body = text((await c.get('/account?refresh=1')).html);
		expect(body).toContain('利用終了日');
		expect(body).not.toContain('次回請求日');
		expect(planOf(userId).cancel_at_period_end).toBe(1);
	});

	it('アカウント画面に契約状態が出る', async () => {
		const body = text((await c.get('/account')).html);

		expect(body).toContain('Pro');
		expect(body).toContain('支払い・解約の管理'); // customer があるので出る
	});

	it('未ログインでは決済経路に入れない', async () => {
		const anon = new Client(app.origin);
		for (const path of ['/billing/checkout', '/billing/portal']) {
			const res = await anon.post(path);
			expect(res.status).toBe(303);
			expect(res.location).toBe('/');
		}
	});
});
