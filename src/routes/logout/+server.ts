import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { SESSION_COOKIE, clearSessionCookie, deleteSession } from '#lib/server/auth.js';

export const POST: RequestHandler = ({ cookies }) => {
	const sessionId = cookies.get(SESSION_COOKIE);
	if (sessionId) deleteSession(sessionId);
	clearSessionCookie(cookies);
	redirect(303, '/');
};
