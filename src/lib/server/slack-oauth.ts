import * as env from '$app/env/private';
import { fetchWithRetry, SourceError } from './http';

/**
 * Slack の OAuth 配布（Marketplace 非掲載の公開配布アプリ）。
 *
 * これまでの「自分のワークスペースに内部アプリを作ってトークンを貼る」方式（0001）は
 * エンジニアには払える摩擦だが、広告で非エンジニアの流入を買い始めたら前提が崩れた。
 * Slack アプリの Public Distribution を有効にすると、**Marketplace の審査なしで**
 * どのワークスペースの人でも OAuth からインストールできる。`search:read` は
 * Marketplace の拒否スコープだが、審査を受けない非掲載アプリはその対象外。
 *
 * **手動トークン方式は残す。** 配布アプリは「承認済みアプリのみ許可」のワークスペースで
 * 詰まる（内部アプリはそこを通れる）ので、両方あって初めて全員に経路がある。
 *
 * 未設定なら連携画面に OAuth ボタンが出ないだけ。他の OAuth（Google/Jira）と同じ扱い。
 */

export const SLACK_STATE_COOKIE = 'worklog_slack_state';

// トークン交換は Web API と同じホストなので、E2E は SLACK_API_BASE ごとスタブへ向く
const API = () => env.SLACK_API_BASE || 'https://slack.com/api/';

export function isSlackOAuthConfigured(): boolean {
	return Boolean(env.SLACK_CLIENT_ID && env.SLACK_CLIENT_SECRET);
}

/**
 * 認可画面の URL。
 *
 * **`user_scope` に入れるのが要点。** `scope` に書くと bot トークン用のスコープになり、
 * search.messages はユーザートークン専用なので使えないアプリができあがる。
 */
export function authorizeUrl(redirectUri: string, state: string): string {
	const params = new URLSearchParams({
		client_id: env.SLACK_CLIENT_ID ?? '',
		user_scope: 'search:read',
		redirect_uri: redirectUri,
		state
	});
	return `https://slack.com/oauth/v2/authorize?${params}`;
}

/** 認可コードをユーザートークン（xoxp-）に換える。 */
export async function exchangeCode(code: string, redirectUri: string): Promise<string> {
	const res = await fetchWithRetry(
		`${API()}oauth.v2.access`,
		{
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8' },
			body: new URLSearchParams({
				client_id: env.SLACK_CLIENT_ID ?? '',
				client_secret: env.SLACK_CLIENT_SECRET ?? '',
				code,
				redirect_uri: redirectUri
			})
		},
		{ source: 'slack', fallbackWaitSec: 5 }
	);

	// Slack は HTTP 200 で ok:false を返すので、ステータスではなく本文で判定する
	const json = (await res.json()) as {
		ok?: boolean;
		error?: string;
		authed_user?: { access_token?: string };
	};
	if (!json.ok) {
		throw new SourceError('slack', `Slack の認可に失敗しました: ${json.error ?? 'unknown_error'}`);
	}

	const token = json.authed_user?.access_token;
	if (!token) {
		throw new SourceError(
			'slack',
			'Slack からユーザートークンが返りませんでした。アプリの User Token Scopes に search:read が設定されているか確認してください。'
		);
	}
	return token;
}
