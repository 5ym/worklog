import * as env from '$app/env/private';
import { dev } from '$app/env';

/**
 * 環境変数の解決。起動時に落とさず、実際に使う場面で分かりやすいエラーを投げる方針。
 * (未設定でもトップページは開けて、何を設定すべきか画面に出せるようにするため)
 */

export const DATABASE_PATH = env.DATABASE_PATH || './data/worklog.db';

/**
 * プラン制限を実際に適用するか。
 * フェーズ1の検証中(精度チューニングのデータを集めたい期間)は false にして
 * 全員に全期間を開けておける。既定は有効。
 */
export const ENFORCE_PLAN_LIMITS = env.ENFORCE_PLAN_LIMITS !== 'false';

/**
 * 到達率のダイジェストを送る時刻（0-23）とタイムゾーン。
 * 日付が変わってすぐでは前日の数字が出揃わないので、既定は朝9時。
 */
export const DIGEST_HOUR = (() => {
	const n = Number(env.DIGEST_HOUR);
	return Number.isInteger(n) && n >= 0 && n <= 23 ? n : 9;
})();
export const DIGEST_TZ = env.DIGEST_TZ || 'Asia/Tokyo';

/**
 * 管理画面に入れる識別子（カンマ区切り）。**GitHub の login とメールアドレスの両方を受け付ける。**
 *
 * メールも見るのは、login 列を後から足した経緯があり、既存ユーザーは再ログインするまで
 * login が空になるため。列の追加で管理者が締め出されるのを避ける。
 *
 * org のメンバーシップを GitHub に問い合わせる方式にしなかったのは、read:org が必要になり
 * 管理者1人のために全ユーザーの同意画面に権限が1つ増えるため（docs/decisions/0003 の方針）。
 * org 全体に開きたくなったら isAdmin を差し替える。
 */
export const ADMIN_IDENTIFIERS = (env.ADMIN_GITHUB_LOGINS ?? '')
	.split(',')
	.map((s) => s.trim().toLowerCase())
	.filter(Boolean);

export function githubOAuthConfig(): { clientId: string; clientSecret: string } {
	const clientId = env.GITHUB_CLIENT_ID?.trim();
	const clientSecret = env.GITHUB_CLIENT_SECRET?.trim();
	if (!clientId || !clientSecret) {
		throw new Error(
			'GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET が未設定です。.env.example を参照して .env を作成してください。'
		);
	}
	return { clientId, clientSecret };
}

export function stripeConfig(): { secretKey: string; priceId: string; webhookSecret: string } {
	const secretKey = env.STRIPE_SECRET_KEY?.trim();
	const priceId = env.STRIPE_PRICE_ID?.trim();
	const webhookSecret = env.STRIPE_WEBHOOK_SECRET?.trim();
	if (!secretKey || !priceId || !webhookSecret) {
		throw new Error(
			'STRIPE_SECRET_KEY / STRIPE_PRICE_ID / STRIPE_WEBHOOK_SECRET が未設定です。.env.example を参照してください。'
		);
	}
	return { secretKey, priceId, webhookSecret };
}

/** Slack トークン暗号化キー(32バイト)。dev では未設定時に固定キーへフォールバックする。 */
export function encryptionKey(): Buffer {
	const raw = env.ENCRYPTION_KEY?.trim();
	if (!raw) {
		if (dev) {
			// 開発用の固定キー。これで暗号化されたデータを本番へ持ち込まないこと。
			return Buffer.alloc(32, 'worklog-dev-key');
		}
		throw new Error('ENCRYPTION_KEY が未設定です。`openssl rand -base64 32` で生成してください。');
	}
	const key = Buffer.from(raw, 'base64');
	if (key.length !== 32) {
		throw new Error(
			`ENCRYPTION_KEY は base64 の32バイトである必要があります (現在 ${key.length} バイト)。`
		);
	}
	return key;
}

/** 設定状況を画面の案内に出すため */
export function configStatus() {
	return {
		github: Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET),
		stripe: Boolean(env.STRIPE_SECRET_KEY && env.STRIPE_PRICE_ID && env.STRIPE_WEBHOOK_SECRET),
		githubApp: Boolean(env.GITHUB_APP_ID && env.GITHUB_APP_SLUG && env.GITHUB_APP_PRIVATE_KEY),
		encryptionKey: Boolean(env.ENCRYPTION_KEY) || dev,
		enforcePlanLimits: ENFORCE_PLAN_LIMITS
	};
}
