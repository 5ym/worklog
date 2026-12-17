import type { ExternalIdentity } from './auth';
import { githubOAuthConfig } from './env';

/**
 * GitHub OAuth はログイン専用。要求スコープは read:user と user:email だけ。
 *
 * repo スコープは要求しない。private リポジトリのコミットを稼働ソースとして読むには
 * repo が必要だが、それは「GitHub を稼働ソースとして繋ぐ」別ステップで追加認可する。
 * ログイン画面で全リポジトリの読み書き権限を要求するのは、トークンを預かるサービスとして筋が悪い。
 *
 * アクセストークンはアイデンティティ取得後に破棄し、保存しない。
 */
export const GITHUB_LOGIN_SCOPES = 'read:user user:email';

/** CSRF 対策の state を一時的に置くクッキー名 */
export const OAUTH_STATE_COOKIE = 'worklog_oauth_state';

export function authorizeUrl(redirectUri: string, state: string): string {
	const { clientId } = githubOAuthConfig();
	const params = new URLSearchParams({
		client_id: clientId,
		redirect_uri: redirectUri,
		scope: GITHUB_LOGIN_SCOPES,
		state,
		allow_signup: 'true'
	});
	return `https://github.com/login/oauth/authorize?${params}`;
}

async function exchangeCodeForToken(code: string, redirectUri: string): Promise<string> {
	const { clientId, clientSecret } = githubOAuthConfig();
	const res = await fetch('https://github.com/login/oauth/access_token', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
		body: JSON.stringify({
			client_id: clientId,
			client_secret: clientSecret,
			code,
			redirect_uri: redirectUri
		})
	});
	if (!res.ok) throw new Error(`GitHub トークン交換に失敗しました (HTTP ${res.status})`);

	const json = (await res.json()) as { access_token?: string; error_description?: string };
	if (!json.access_token) {
		throw new Error(`GitHub トークン交換に失敗しました: ${json.error_description ?? '不明なエラー'}`);
	}
	return json.access_token;
}

async function githubGet<T>(path: string, token: string): Promise<T> {
	const res = await fetch(`https://api.github.com${path}`, {
		headers: {
			Authorization: `Bearer ${token}`,
			Accept: 'application/vnd.github+json',
			'User-Agent': 'worklog',
			'X-GitHub-Api-Version': '2022-11-28'
		}
	});
	if (!res.ok) throw new Error(`GitHub API ${path} が失敗しました (HTTP ${res.status})`);
	return res.json() as Promise<T>;
}

/** 認可コードからログイン用のアイデンティティを取得する。トークンはここで使い切って破棄する。 */
export async function fetchIdentity(code: string, redirectUri: string): Promise<ExternalIdentity> {
	const token = await exchangeCodeForToken(code, redirectUri);

	const user = await githubGet<{
		id: number;
		login: string;
		name: string | null;
		email: string | null;
		avatar_url: string | null;
	}>('/user', token);

	let email = user.email;
	// 公開プロフィールのメールは GitHub 側で確認済みのものしか設定できない
	let verified = Boolean(email);
	if (!email) {
		// プロフィールでメールを公開していない場合は user:email スコープで取得する
		const emails = await githubGet<{ email: string; primary: boolean; verified: boolean }[]>(
			'/user/emails',
			token
		);
		const primary = emails.find((e) => e.primary && e.verified);
		const fallback = emails[0];
		email = primary?.email ?? fallback?.email ?? null;
		// **確認済みかどうかを持ち回る。** ここが紐づけの可否を決める
		verified = Boolean(primary) || Boolean(fallback?.verified);
	}

	return {
		provider: 'github',
		providerUserId: String(user.id),
		login: user.login,
		email,
		emailVerified: verified,
		displayName: user.name ?? user.login,
		avatarUrl: user.avatar_url
	};
}
