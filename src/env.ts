import { defineEnvVars } from '@sveltejs/kit/env';

/**
 * サーバーが読む環境変数の一覧。SvelteKit 3 からは**ここに書いたものしか読めない**
 * (`$app/env/private`。`$env/dynamic/private` もこの一覧を経由するので、書き漏らすと黙って undefined になる)。
 *
 * どれも「未設定でも起動はする」扱いにしている。必須かどうかは使う場面で判断し、
 * 分かりやすいエラーを出す方針 (#lib/server/env.ts) なので、ここでは弾かない。
 * 起動時・ビルド時に落ちると、未設定のまま画面で案内を出すことができなくなる。
 */
const optional = { schema: (value: string | undefined) => value };

export const variables = defineEnvVars({
	// --- 基本 ---
	DATABASE_PATH: optional,
	ENCRYPTION_KEY: optional,
	ENFORCE_PLAN_LIMITS: optional,
	ADMIN_GITHUB_LOGINS: optional,
	DIGEST_HOUR: optional,
	DIGEST_TZ: optional,
	MATTERMOST_WEBHOOK_URL: optional,

	// --- ログイン ---
	GITHUB_CLIENT_ID: optional,
	GITHUB_CLIENT_SECRET: optional,
	GOOGLE_LOGIN_CLIENT_ID: optional,
	GOOGLE_LOGIN_SECRET: optional,

	// --- 稼働ソースの連携 ---
	GITHUB_APP_ID: optional,
	GITHUB_APP_SLUG: optional,
	GITHUB_APP_PRIVATE_KEY: optional,
	SLACK_CLIENT_ID: optional,
	SLACK_CLIENT_SECRET: optional,
	JIRA_CLIENT_ID: optional,
	JIRA_CLIENT_SECRET: optional,
	GOOGLE_CLIENT_ID: optional,
	GOOGLE_CLIENT_SECRET: optional,

	// --- 課金 ---
	STRIPE_SECRET_KEY: optional,
	STRIPE_PRICE_ID: optional,
	STRIPE_WEBHOOK_SECRET: optional,

	// --- テスト専用 (E2E がスタブへ向ける。本番では設定しない) ---
	E2E_LOGIN_SECRET: optional,
	SLACK_API_BASE: optional,
	GITHUB_API_BASE: optional,
	BACKLOG_API_BASE: optional,
	JIRA_AUTH_BASE: optional,
	JIRA_CLOUD_API_BASE: optional,
	GOOGLE_AUTH_BASE: optional,
	GOOGLE_TOKEN_BASE: optional,
	GOOGLE_USERINFO_BASE: optional,
	GOOGLE_DRIVE_API_BASE: optional,
	GOOGLE_DRIVE_ACTIVITY_API_BASE: optional,
	GOOGLE_LOGIN_AUTH_BASE: optional,
	GOOGLE_LOGIN_TOKEN_BASE: optional,
	GOOGLE_LOGIN_USERINFO_BASE: optional,
	STRIPE_API_BASE: optional,
	// CSV の API が Plane を待つ時間 (ms)。E2E で「待ちきれなかった」を短く起こす用。dev のときだけ読む
	REPORT_API_WAIT_MS: optional
});
