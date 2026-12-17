import * as env from '$app/env/private';
import type { ExternalIdentity } from './auth';

/**
 * Google ログイン。**稼働ソースのドライブ連携とは別の資格情報を使う。**
 *
 * 分けている理由が本質的。ドライブ側は制限付きスコープを審査なしで使っており
 * （[0011](../../../docs/decisions/0011-google-drive-testing-mode.md)）、
 * Google がそのプロジェクトを止める可能性がゼロではない。同じ資格情報を使い回すと、
 * **その日にログインまで巻き添えで死んで全員が締め出される。**
 * ログインが要求するのは非センシティブなスコープだけなので、別プロジェクトなら無傷でいられる。
 *
 * GitHub でログイン用の OAuth App と稼働ソース用の GitHub App を分けたのと同じ理屈
 * （[0003](../../../docs/decisions/0003-auth-github-only.md) / [0008](../../../docs/decisions/0008-github-app.md)）。
 *
 * アクセストークンはアイデンティティ取得後に破棄し、保存しない。
 */

const AUTH_BASE = env.GOOGLE_LOGIN_AUTH_BASE || 'https://accounts.google.com';
const TOKEN_BASE = env.GOOGLE_LOGIN_TOKEN_BASE || 'https://oauth2.googleapis.com';
const USERINFO_BASE = env.GOOGLE_LOGIN_USERINFO_BASE || 'https://openidconnect.googleapis.com';

/** 本人確認に要る最小限。どれも非センシティブなので審査も人数の上限も関係しない。 */
export const GOOGLE_LOGIN_SCOPES = 'openid email profile';

export const GOOGLE_LOGIN_STATE_COOKIE = 'worklog_google_login_state';

export const isGoogleLoginConfigured = () =>
	Boolean(env.GOOGLE_LOGIN_CLIENT_ID && env.GOOGLE_LOGIN_SECRET);

function config(): { clientId: string; clientSecret: string } {
	const clientId = env.GOOGLE_LOGIN_CLIENT_ID?.trim();
	const clientSecret = env.GOOGLE_LOGIN_SECRET?.trim();
	if (!clientId || !clientSecret) {
		throw new Error('GOOGLE_LOGIN_CLIENT_ID / GOOGLE_LOGIN_SECRET が未設定です。');
	}
	return { clientId, clientSecret };
}

export function authorizeUrl(redirectUri: string, state: string): string {
	const { clientId } = config();
	const params = new URLSearchParams({
		client_id: clientId,
		redirect_uri: redirectUri,
		response_type: 'code',
		scope: GOOGLE_LOGIN_SCOPES,
		state,
		// ログインなのでリフレッシュトークンは要らない。毎回同意を出す必要も無い
		prompt: 'select_account'
	});
	return `${AUTH_BASE}/o/oauth2/v2/auth?${params}`;
}

async function exchangeCodeForToken(code: string, redirectUri: string): Promise<string> {
	const { clientId, clientSecret } = config();
	const res = await fetch(`${TOKEN_BASE}/token`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams({
			client_id: clientId,
			client_secret: clientSecret,
			code,
			redirect_uri: redirectUri,
			grant_type: 'authorization_code'
		})
	});

	const json = (await res.json().catch(() => ({}))) as {
		access_token?: string;
		error_description?: string;
		error?: string;
	};
	if (!res.ok || !json.access_token) {
		throw new Error(
			`Google トークン交換に失敗しました: ${json.error_description ?? json.error ?? `HTTP ${res.status}`}`
		);
	}
	return json.access_token;
}

/** 認可コードからログイン用のアイデンティティを取得する。トークンはここで使い切って破棄する。 */
export async function fetchIdentity(code: string, redirectUri: string): Promise<ExternalIdentity> {
	const token = await exchangeCodeForToken(code, redirectUri);

	const res = await fetch(`${USERINFO_BASE}/v1/userinfo`, {
		headers: { Authorization: `Bearer ${token}` }
	});
	if (!res.ok) throw new Error(`Google のユーザー情報を取得できませんでした (HTTP ${res.status})`);

	const me = (await res.json()) as {
		sub?: string;
		email?: string;
		email_verified?: boolean;
		name?: string;
		picture?: string;
	};
	if (!me.sub) throw new Error('Google のユーザー情報を取得できませんでした。');

	return {
		provider: 'google',
		providerUserId: me.sub,
		// login は GitHub の login 相当（管理者の許可リストの照合に使う）。Google には無い
		login: null,
		email: me.email ?? null,
		// **確認済みでない限り紐づけに使わない。** ここを緩めると、他人のメールを名乗るだけで
		// 既存アカウントに入れてしまう
		emailVerified: Boolean(me.email_verified),
		displayName: me.name ?? me.email ?? null,
		avatarUrl: me.picture ?? null
	};
}
