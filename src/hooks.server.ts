import type { Handle, HandleServerError } from '@sveltejs/kit/hooks';
import { SESSION_COOKIE, resolveSession } from '#lib/server/auth.js';
import { purgeExpiredSessions } from '#lib/server/account.js';
import { nowSec } from '#lib/server/db.js';
import { notifyError } from '#lib/server/notify.js';
import { maybeSendDigest } from '#lib/server/digest.js';

/** 期限切れセッションの掃除を1時間おきに1回だけ走らせる(専用のスケジューラを持たない) */
const PURGE_INTERVAL_SEC = 60 * 60;
let lastPurge = 0;

function maybePurge(): void {
	const now = nowSec();
	if (now - lastPurge < PURGE_INTERVAL_SEC) return;
	lastPurge = now;
	try {
		purgeExpiredSessions(now);
	} catch (e) {
		console.error('[session purge]', e);
		notifyError('セッションの掃除に失敗', e);
	}
}

/**
 * 到達率のダイジェストも同じ形で回す。毎リクエスト判定すると DB を無駄に叩くので、
 * 10分に1回だけ中を見る（送る時刻からの遅れが最大10分に収まる）。
 */
const DIGEST_CHECK_INTERVAL_SEC = 10 * 60;
let lastDigestCheck = 0;

function maybeDigest(): void {
	const now = nowSec();
	if (now - lastDigestCheck < DIGEST_CHECK_INTERVAL_SEC) return;
	lastDigestCheck = now;
	try {
		maybeSendDigest(now);
	} catch (e) {
		console.error('[digest]', e);
		notifyError('到達率の通知に失敗', e);
	}
}

export const handle: Handle = async ({ event, resolve }) => {
	event.locals.user = resolveSession(event.cookies.get(SESSION_COOKIE));
	maybePurge();
	maybeDigest();

	const response = await resolve(event);

	/*
	 * 自前では外部リソースを一切読み込まないので、CSP は素で厳しくできる。
	 * 例外が2つある。
	 *
	 *   1. Stripe Checkout / Portal は**別オリジンへのページ遷移**なので form-action だけ許す
	 *   2. Cloudflare Web Analytics は **Cloudflare が HTML に script を差し込む**ので、
	 *      こちらが許可しない限り必ずブロックされる（実際にブロックされて計測が動いていなかった）
	 *
	 * 2 は「外部に何も送らない」構成をひとつ崩す。それでも入れているのは、
	 * **どこから来て何人が離脱したかが分からないと、次に何を直すか決められない**ため。
	 * 送られるのは閲覧したパスと参照元だけで、cookie も個人の識別子も使わない
	 * （プライバシーポリシーにも明記する）。
	 */
	response.headers.set(
		'Content-Security-Policy',
		[
			"default-src 'self'",
			"img-src 'self' data:",
			// SvelteKit のハイドレーションはインラインスクリプトを使うため unsafe-inline が必要
			"script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com",
			"style-src 'self' 'unsafe-inline'",
			// 計測ビーコンの送信先
			"connect-src 'self' https://cloudflareinsights.com https://static.cloudflareinsights.com",
			"form-action 'self' https://checkout.stripe.com https://billing.stripe.com",
			"frame-ancestors 'none'",
			"base-uri 'self'",
			"object-src 'none'"
		].join('; ')
	);
	/*
	 * HTML はキャッシュさせない。
	 *
	 * ヘッダーにログイン状態（名前・管理リンク）が入るので、ページ単位で内容が
	 * 利用者ごとに違う。Cache-Control が無いと
	 *   - ブラウザがログイン中のページを再利用し、ログアウトしたのに戻って見える
	 *   - CDN のキャッシュ設定を一度でも緩めると、他人のページが配られる
	 * の2つが起きる。CDN（Cloudflare）を前に置いた以上、既定に頼らず明示する。
	 *
	 * ビルド成果物（/_app/immutable/...）はファイル名にハッシュが入っていて
	 * SvelteKit 側が長期キャッシュを付けるので、ここでは触らない。
	 */
	if (response.headers.get('content-type')?.includes('text/html')) {
		response.headers.set('Cache-Control', 'private, no-store');
	}

	response.headers.set('X-Content-Type-Options', 'nosniff');
	response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
	response.headers.set('X-Frame-Options', 'DENY');
	response.headers.set(
		'Permissions-Policy',
		'camera=(), microphone=(), geolocation=(), payment=()'
	);

	return response;
};

/**
 * 画面に返すのは定型文だけにする（トークンなどが混ざる可能性があるため）。
 * 中身はサーバーログと Mattermost へ送る。送信側で資格情報は伏せている。
 */
export const handleServerError: HandleServerError = ({ kind, error, event }) => {
	/*
	 * `error(400, '…')` で投げたもの (kind: 'app') は SvelteKit 3 からここを通る。
	 * 2 までと同じく素通しにする: 文言は利用者向けに書いたものなので画面にそのまま出し、
	 * 通知もしない (入力の誤りで Mattermost が鳴らないように)
	 */
	if (kind === 'app') return;
	console.error(`[error] ${event.request.method} ${event.url.pathname}`, error);
	notifyError('サーバーエラー', error, `${event.request.method} ${event.url.pathname}`);
	return { message: '処理中にエラーが発生しました。' };
};
