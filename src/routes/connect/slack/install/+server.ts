import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { authorizeUrl, isSlackOAuthConfigured, SLACK_STATE_COOKIE } from '#lib/server/slack-oauth.js';
import { canAddConnection, getPlan } from '#lib/server/entitlement.js';
import { randomId } from '#lib/server/crypto.js';
import { recordFunnelEvent } from '#lib/server/funnel-events.js';

/** Slack の認可画面へ送る。戻り先の照合用に state をクッキーへ置く。 */
export const GET: RequestHandler = ({ locals, cookies, url }) => {
	if (!locals.user) redirect(303, '/');
	// ボタンを押した事実。この先の redirect は throw で抜けるので、必ずここで記録する
	recordFunnelEvent(locals.user.id, 'connect_attempt', 'slack');
	if (!isSlackOAuthConfigured()) redirect(303, '/connect?slack_error=unconfigured');

	// Google/GitHub と違い「認可し直し」の免除はしない。Slack は1接続=1ワークスペースで、
	// 認可のたびに別のワークスペースを選べる = 接続が実際に増えうる。
	// フォーム経路（?/slack）が無条件に上限を見ているのとも揃える。
	if (!canAddConnection(locals.user.id, getPlan(locals.user.id))) {
		// 上限で弾かれたのも「試したのに繋げなかった」（フォーム経路と揃える）
		recordFunnelEvent(locals.user.id, 'connect_error', 'slack');
		redirect(303, '/connect?slack_error=pro');
	}

	const state = randomId();
	cookies.set(SLACK_STATE_COOKIE, state, {
		path: '/',
		httpOnly: true,
		sameSite: 'lax',
		secure: url.protocol === 'https:',
		maxAge: 600
	});

	redirect(303, authorizeUrl(`${url.origin}/connect/slack/callback`, state), { external: true });
};
