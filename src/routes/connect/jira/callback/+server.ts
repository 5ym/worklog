import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { accessibleSites, exchangeCode, JIRA_STATE_COOKIE } from '#lib/server/jira-oauth.js';
import { notifyConnectFailure } from '#lib/server/notify.js';
import { connectJiraOAuth } from '#lib/server/sources/index.js';
import { recordFunnelEvent } from '#lib/server/funnel-events.js';

/**
 * Jira の認可からの戻り先。開発者コンソールの Callback URL にこの URL を登録する。
 *
 * 1回の認可で複数サイトを選べるので、サイトごとに1接続を作る。
 */
export const GET: RequestHandler = async ({ locals, url, cookies }) => {
	if (!locals.user) redirect(303, '/');

	const expected = cookies.get(JIRA_STATE_COOKIE);
	cookies.delete(JIRA_STATE_COOKIE, { path: '/' });

	const state = url.searchParams.get('state');
	// state 不一致は、他人の認可を本人のアカウントに結び付けられる経路になる
	if (!expected || !state || state !== expected) redirect(303, '/connect?jira_error=state');

	const code = url.searchParams.get('code');
	if (!code) {
		recordFunnelEvent(locals.user.id, 'connect_error', 'jira');
		redirect(303, '/connect?jira_error=cancelled');
	}

	try {
		const tokens = await exchangeCode(code, `${url.origin}/connect/jira/callback`);
		const sites = await accessibleSites(tokens.accessToken);
		if (sites.length === 0) {
			recordFunnelEvent(locals.user.id, 'connect_error', 'jira');
			redirect(303, '/connect?jira_error=nosite');
		}

		await connectJiraOAuth(locals.user.id, tokens, sites);
	} catch (e) {
		// redirect() は例外で流れるので、ここで握り潰さない
		if (e instanceof Response || (e as { status?: number })?.status) throw e;
		const msg = e instanceof Error ? e.message : String(e);
		recordFunnelEvent(locals.user.id, 'connect_error', 'jira');
		notifyConnectFailure('jira', locals.user.email, msg);
		redirect(303, `/connect?jira_error=${encodeURIComponent(msg)}`);
	}

	recordFunnelEvent(locals.user.id, 'connect_success', 'jira');
	redirect(303, '/connect?jira=connected');
};
