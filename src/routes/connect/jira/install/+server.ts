import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { authorizeUrl, isJiraOAuthConfigured, JIRA_STATE_COOKIE } from '#lib/server/jira-oauth.js';
import { canAddConnection, getPlan } from '#lib/server/entitlement.js';
import { listJiraConnections } from '#lib/server/sources/index.js';
import { randomId } from '#lib/server/crypto.js';
import { recordFunnelEvent } from '#lib/server/funnel-events.js';

/** Jira の認可画面へ送る。戻り先の照合用に state をクッキーへ置く。 */
export const GET: RequestHandler = ({ locals, cookies, url }) => {
	if (!locals.user) redirect(303, '/');
	// ボタンを押した事実。この先の redirect は throw で抜けるので、必ずここで記録する
	recordFunnelEvent(locals.user.id, 'connect_attempt', 'jira');
	if (!isJiraOAuthConfigured()) redirect(303, '/connect?jira_error=unconfigured');

	// 既に繋いでいるなら「認可し直し」なので上限に数えない
	const already = listJiraConnections(locals.user.id).length > 0;
	if (!already && !canAddConnection(locals.user.id, getPlan(locals.user.id))) {
		// 上限で弾かれたのも「試したのに繋げなかった」（フォーム経路と揃える）
		recordFunnelEvent(locals.user.id, 'connect_error', 'jira');
		redirect(303, '/connect?jira_error=pro');
	}

	const state = randomId();
	cookies.set(JIRA_STATE_COOKIE, state, {
		path: '/',
		httpOnly: true,
		sameSite: 'lax',
		secure: url.protocol === 'https:',
		maxAge: 600
	});

	redirect(303, authorizeUrl(`${url.origin}/connect/jira/callback`, state), { external: true });
};
