import { error, redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { fetchIdentity, GOOGLE_LOGIN_STATE_COOKIE } from '#lib/server/google-login.js';
import { createSession, setSessionCookie, upsertUserByIdentity } from '#lib/server/auth.js';
import { postLoginPath } from '#lib/server/intent.js';

export const GET: RequestHandler = async ({ url, cookies }) => {
	const code = url.searchParams.get('code');
	const state = url.searchParams.get('state');
	const expectedState = cookies.get(GOOGLE_LOGIN_STATE_COOKIE);
	cookies.delete(GOOGLE_LOGIN_STATE_COOKIE, { path: '/' });

	if (url.searchParams.get('error')) {
		error(400, `Google の認可が中断されました: ${url.searchParams.get('error') ?? ''}`);
	}
	if (!code) error(400, '認可コードがありません。');
	if (!state || state !== expectedState) {
		error(400, 'state が一致しません。もう一度ログインしてください。');
	}

	const identity = await fetchIdentity(code, `${url.origin}/auth/google/callback`);
	const userId = upsertUserByIdentity(identity);
	const session = createSession(userId);
	setSessionCookie(cookies, session.id, session.expiresAt);

	redirect(303, postLoginPath(cookies));
};
