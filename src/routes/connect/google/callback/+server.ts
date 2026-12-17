import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { exchangeCode, GOOGLE_STATE_COOKIE } from '#lib/server/google-oauth.js';
import { notifyConnectFailure } from '#lib/server/notify.js';
import { connectGoogle } from '#lib/server/sources/index.js';
import { recordFunnelEvent } from '#lib/server/funnel-events.js';

/**
 * Google の認可からの戻り先。Cloud Console の「承認済みのリダイレクト URI」にこの URL を登録する。
 */
export const GET: RequestHandler = async ({ locals, url, cookies }) => {
	if (!locals.user) redirect(303, '/');

	const expected = cookies.get(GOOGLE_STATE_COOKIE);
	cookies.delete(GOOGLE_STATE_COOKIE, { path: '/' });

	const state = url.searchParams.get('state');
	// state 不一致は、他人の認可を本人のアカウントに結び付けられる経路になる
	if (!expected || !state || state !== expected) redirect(303, '/connect?google_error=state');

	const code = url.searchParams.get('code');
	if (!code) {
		recordFunnelEvent(locals.user.id, 'connect_error', 'google');
		redirect(303, '/connect?google_error=cancelled');
	}

	try {
		const tokens = await exchangeCode(code, `${url.origin}/connect/google/callback`);
		await connectGoogle(locals.user.id, tokens);
	} catch (e) {
		// redirect() は例外で流れるので、ここで握り潰さない
		if (e instanceof Response || (e as { status?: number })?.status) throw e;
		const msg = e instanceof Error ? e.message : String(e);
		recordFunnelEvent(locals.user.id, 'connect_error', 'google');
		notifyConnectFailure('google', locals.user.email, msg);
		redirect(303, `/connect?google_error=${encodeURIComponent(msg)}`);
	}

	recordFunnelEvent(locals.user.id, 'connect_success', 'google');
	redirect(303, '/connect?google=connected');
};
