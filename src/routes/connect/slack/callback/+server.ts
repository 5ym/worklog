import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { exchangeCode, SLACK_STATE_COOKIE } from '#lib/server/slack-oauth.js';
import { connectSlack } from '#lib/server/sources/index.js';
import { canAddConnection, getPlan } from '#lib/server/entitlement.js';
import { notifyConnectFailure } from '#lib/server/notify.js';
import { recordFunnelEvent } from '#lib/server/funnel-events.js';

/**
 * Slack の認可からの戻り先。アプリ設定の Redirect URLs にこの URL を登録する。
 *
 * トークンの検証と保存は手動貼り付けと同じ connectSlack を通す。
 * 経路が2つあっても、保存される接続の形は1つにしておく。
 */
export const GET: RequestHandler = async ({ locals, url, cookies }) => {
	if (!locals.user) redirect(303, '/');

	const expected = cookies.get(SLACK_STATE_COOKIE);
	cookies.delete(SLACK_STATE_COOKIE, { path: '/' });

	const state = url.searchParams.get('state');
	// state 不一致は、他人の認可を本人のアカウントに結び付けられる経路になる
	if (!expected || !state || state !== expected) redirect(303, '/connect?slack_error=state');

	const code = url.searchParams.get('code');
	if (!code) {
		recordFunnelEvent(locals.user.id, 'connect_error', 'slack');
		redirect(303, '/connect?slack_error=cancelled');
	}

	// 認可画面で10分待ってから戻ることもできるので、上限はここでも見る（install の判定は早期リターン用）
	if (!canAddConnection(locals.user.id, getPlan(locals.user.id))) {
		recordFunnelEvent(locals.user.id, 'connect_error', 'slack');
		redirect(303, '/connect?slack_error=pro');
	}

	try {
		const token = await exchangeCode(code, `${url.origin}/connect/slack/callback`);
		await connectSlack(locals.user.id, token);
	} catch (e) {
		// redirect() は例外で流れるので、ここで握り潰さない
		if (e instanceof Response || (e as { status?: number })?.status) throw e;
		const msg = e instanceof Error ? e.message : String(e);
		recordFunnelEvent(locals.user.id, 'connect_error', 'slack');
		notifyConnectFailure('slack', locals.user.email, msg);
		redirect(303, `/connect?slack_error=${encodeURIComponent(msg)}`);
	}

	recordFunnelEvent(locals.user.id, 'connect_success', 'slack');
	redirect(303, '/connect?slack=connected');
};
