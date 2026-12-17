import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { authorizeUrl, OAUTH_STATE_COOKIE } from '#lib/server/github-oauth.js';
import { randomId } from '#lib/server/crypto.js';

export const GET: RequestHandler = ({ cookies, url }) => {
	const state = randomId();
	cookies.set(OAUTH_STATE_COOKIE, state, {
		path: '/',
		httpOnly: true,
		sameSite: 'lax',
		secure: url.protocol === 'https:',
		maxAge: 60 * 10
	});

	redirect(302, authorizeUrl(`${url.origin}/auth/github/callback`, state), { external: true });
};
