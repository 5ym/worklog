import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { installUrl, isGithubAppConfigured } from '#lib/server/github-app.js';
import { listGithubConnections } from '#lib/server/sources/index.js';
import { canAddConnection, getPlan } from '#lib/server/entitlement.js';
import { randomId } from '#lib/server/crypto.js';
import { recordFunnelEvent } from '#lib/server/funnel-events.js';
import { GITHUB_INSTALL_STATE_COOKIE } from '#lib/server/github-app-state.js';

/** GitHub App のインストール画面へ送る。戻り先の照合用に state をクッキーへ置く。 */
export const GET: RequestHandler = ({ locals, cookies, url }) => {
	if (!locals.user) redirect(303, '/');
	// ボタンを押した事実。この先の redirect は throw で抜けるので、必ずここで記録する
	recordFunnelEvent(locals.user.id, 'connect_attempt', 'github');
	// 既にインストール済みなら「入れ直し・対象リポジトリの変更」なので上限に数えない
	const already = listGithubConnections(locals.user.id).length > 0;
	if (!already && !canAddConnection(locals.user.id, getPlan(locals.user.id))) {
		// 上限で弾かれたのも「試したのに繋げなかった」（フォーム経路と揃える）
		recordFunnelEvent(locals.user.id, 'connect_error', 'github');
		redirect(303, '/connect?github_error=pro');
	}
	if (!isGithubAppConfigured()) redirect(303, '/connect?github_error=unconfigured');

	const state = randomId();
	cookies.set(GITHUB_INSTALL_STATE_COOKIE, state, {
		path: '/',
		httpOnly: true,
		sameSite: 'lax',
		secure: url.protocol === 'https:',
		maxAge: 600
	});

	redirect(303, installUrl(state), { external: true });
};
