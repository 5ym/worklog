import { error, redirect } from '@sveltejs/kit';
import { dev } from '$app/env';
import * as env from '$app/env/private';
import type { RequestHandler } from './$types';
import { createSession, setSessionCookie, upsertUserByIdentity } from '#lib/server/auth.js';
import { postLoginPath } from '#lib/server/intent.js';
import { db, nowSec } from '#lib/server/db.js';

/**
 * E2E テスト専用のログイン。GitHub OAuth を CI で通せないため。
 *
 * 二重に閉じている:
 *   1. `dev` が false（= 本番ビルド）ならこのハンドラは何もせず 404 を返す
 *   2. `E2E_LOGIN_SECRET` が未設定、または一致しなければ 404
 *
 * 1 があるので、本番の環境変数に E2E_LOGIN_SECRET が混入しても経路は開かない。
 */
export const POST: RequestHandler = async ({ request, cookies }) => {
	const secret = env.E2E_LOGIN_SECRET;
	if (!dev || !secret) error(404, 'Not found');

	const form = await request.formData();
	if (String(form.get('secret') ?? '') !== secret) error(404, 'Not found');

	const email = String(form.get('email') ?? 'e2e@example.com');
	const plan = String(form.get('plan') ?? 'free') === 'pro' ? 'pro' : 'free';

	const userId = upsertUserByIdentity({
		provider: String(form.get('provider') ?? 'github') === 'google' ? 'google' : 'github',
		providerUserId: String(form.get('providerUserId') ?? `e2e:${email}`),
		login: String(form.get('login') ?? email.split('@')[0]),
		email,
		// 紐づけの検証ができるよう、確認済みかどうかもテストから指定できるようにする
		emailVerified: String(form.get('emailVerified') ?? '1') !== '0',
		displayName: 'E2E User',
		avatarUrl: null
	});
	db().prepare('UPDATE users SET plan = ?, plan_updated_at = ? WHERE id = ?').run(plan, nowSec(), userId);

	const session = createSession(userId);
	setSessionCookie(cookies, session.id, session.expiresAt);

	redirect(303, postLoginPath(cookies));
};
