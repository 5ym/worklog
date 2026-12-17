import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { connectGithubInstallation, listGithubConnections } from '#lib/server/sources/index.js';
import { canAddConnection, getPlan } from '#lib/server/entitlement.js';
import { GITHUB_INSTALL_STATE_COOKIE } from '#lib/server/github-app-state.js';
import { recordFunnelEvent } from '#lib/server/funnel-events.js';

/**
 * GitHub App の Setup URL。インストール後にここへ戻ってくる。
 *
 * 注意: GitHub 側の「アプリ設定 → Setup URL」に同じ URL を登録し、
 * "Redirect on update" も有効にしておくこと。未設定だと戻ってこない。
 */
export const GET: RequestHandler = async ({ locals, url, cookies }) => {
	if (!locals.user) redirect(303, '/');

	const expected = cookies.get(GITHUB_INSTALL_STATE_COOKIE);
	cookies.delete(GITHUB_INSTALL_STATE_COOKIE, { path: '/' });

	const state = url.searchParams.get('state');
	// state 不一致は、他人のインストールを本人のアカウントに結び付けられる経路になる
	if (!expected || !state || state !== expected) {
		redirect(303, '/connect?github_error=state');
	}

	// 既にインストール済みなら「入れ直し・対象リポジトリの変更」なので上限に数えない
	const already = listGithubConnections(locals.user.id).length > 0;
	if (!already && !canAddConnection(locals.user.id, getPlan(locals.user.id))) {
		redirect(303, '/connect?github_error=pro');
	}

	const installationId = url.searchParams.get('installation_id');
	if (!installationId) {
		recordFunnelEvent(locals.user.id, 'connect_error', 'github');
		redirect(303, '/connect?github_error=cancelled');
	}

	try {
		await connectGithubInstallation(locals.user.id, installationId, locals.user.login ?? '');
	} catch (e) {
		const msg = e instanceof Error ? e.message : String(e);
		recordFunnelEvent(locals.user.id, 'connect_error', 'github');
		redirect(303, `/connect?github_error=${encodeURIComponent(msg)}`);
	}

	recordFunnelEvent(locals.user.id, 'connect_success', 'github');
	redirect(303, '/connect?github=connected');
};
