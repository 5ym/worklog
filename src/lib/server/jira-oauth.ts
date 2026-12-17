import * as env from '$app/env/private';
import { SourceError } from './http';

/**
 * Jira の OAuth 2.0 (3LO)。
 *
 * アプリの登録は開発者コンソールで1回だけで、**どの Jira Cloud サイトのユーザーでも
 * その1組の client id/secret で認可できる**（GitHub App と同じ形）。
 * Marketplace 掲載も管理者承認も要らない。
 *
 * **アプリは Access type = Resource-level で登録すること。** Account-level は
 * 「認可画面でどれを選んだかに関わらずアカウントの全サイトにアクセスできる」もので、
 * 要求権限が過剰になるうえ、**1つのリフレッシュトークンで全サイトを見る形になるので
 * ローテーションと相性が悪い**（サイトごとに接続を作ると、片方の更新でもう片方が無効になる）。
 * Resource-level ならサイトごとに別のトークンが出るので、cloudId ごとに1接続という
 * いまの持ち方がそのまま成立する。
 *
 * 制約が2つある。
 *   - **Jira Cloud 限定。** Data Center / Server には 3LO が無いので、そちらは API トークン方式が残る
 *   - **リフレッシュトークンがローテーションする。** 使うたびに新しいものが発行され、
 *     古いものは無効になる。90日使わないと失効する。**発行のたびに保存し直す必要がある**
 */

// E2E ではスタブへ向ける。未設定なら本物。
const AUTH_BASE = env.JIRA_AUTH_BASE || 'https://auth.atlassian.com';
export const CLOUD_API_BASE = env.JIRA_CLOUD_API_BASE || 'https://api.atlassian.com';

/**
 * 要求するスコープ。読み取りだけ。
 *   read:jira-work … 課題と変更履歴の読み取り
 *   read:jira-user … 自分のアカウント情報（誰の操作かを判別するのに要る）
 *   offline_access … リフレッシュトークン
 */
export const JIRA_SCOPES = 'read:jira-work read:jira-user offline_access';

/** CSRF 対策の state を置くクッキー名。 */
export const JIRA_STATE_COOKIE = 'worklog_jira_state';

export const isJiraOAuthConfigured = () =>
	Boolean(env.JIRA_CLIENT_ID && env.JIRA_CLIENT_SECRET);

function config(): { clientId: string; clientSecret: string } {
	const clientId = env.JIRA_CLIENT_ID?.trim();
	const clientSecret = env.JIRA_CLIENT_SECRET?.trim();
	if (!clientId || !clientSecret) {
		throw new SourceError('jira', 'Jira の OAuth が未設定です（JIRA_CLIENT_ID / JIRA_CLIENT_SECRET）。');
	}
	return { clientId, clientSecret };
}

export function authorizeUrl(redirectUri: string, state: string): string {
	const { clientId } = config();
	const params = new URLSearchParams({
		audience: 'api.atlassian.com',
		client_id: clientId,
		scope: JIRA_SCOPES,
		redirect_uri: redirectUri,
		state,
		response_type: 'code',
		// リフレッシュトークンを確実に受け取るため、毎回同意画面を出す
		prompt: 'consent'
	});
	return `${AUTH_BASE}/authorize?${params}`;
}

export interface JiraTokens {
	accessToken: string;
	refreshToken: string;
}

async function token(body: Record<string, string>): Promise<JiraTokens> {
	const { clientId, clientSecret } = config();
	const res = await fetch(`${AUTH_BASE}/oauth/token`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, ...body })
	});

	if (!res.ok) {
		const text = await res.text();
		throw new SourceError(
			'jira',
			`Jira の認可に失敗しました (HTTP ${res.status}): ${text.slice(0, 160)}`
		);
	}

	const json = (await res.json()) as { access_token?: string; refresh_token?: string };
	if (!json.access_token || !json.refresh_token) {
		// offline_access が無いとリフレッシュトークンが返らない
		throw new SourceError('jira', 'Jira のトークンを取得できませんでした。連携し直してください。');
	}
	return { accessToken: json.access_token, refreshToken: json.refresh_token };
}

export const exchangeCode = (code: string, redirectUri: string) =>
	token({ grant_type: 'authorization_code', code, redirect_uri: redirectUri });

/**
 * リフレッシュトークンからアクセストークンを取り直す。
 * **戻り値の refreshToken は必ず保存すること。**古いほうは無効になる。
 */
export const refreshTokens = (refreshToken: string) =>
	token({ grant_type: 'refresh_token', refresh_token: refreshToken });

export interface JiraSite {
	id: string;
	url: string;
	name: string;
}

/**
 * 認可されたサイトの一覧。
 * Resource-level のアプリなので通常は1件だが、API は配列を返すのでそのまま扱う。
 */
export async function accessibleSites(accessToken: string): Promise<JiraSite[]> {
	const res = await fetch(`${CLOUD_API_BASE}/oauth/token/accessible-resources`, {
		headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' }
	});
	if (!res.ok) {
		throw new SourceError('jira', `Jira のサイト一覧を取得できませんでした (HTTP ${res.status})。`);
	}
	const list = (await res.json()) as { id?: string; url?: string; name?: string }[];
	return list
		.filter((s): s is { id: string; url?: string; name?: string } => Boolean(s.id))
		.map((s) => ({ id: s.id, url: s.url ?? '', name: s.name ?? s.url ?? s.id }));
}
