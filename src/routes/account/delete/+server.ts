import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { deleteAccount } from '#lib/server/account.js';
import { clearSessionCookie, deleteSession, SESSION_COOKIE } from '#lib/server/auth.js';

/**
 * アカウント削除。
 *
 * フォームアクションではなく +server.ts にしているのは、削除後に確実に
 * リダイレクト(303)を返したいため。アクションからの redirect は
 * 非 JS のフォーム送信では 200 でページが再描画され、削除済みユーザーの
 * 画面が一瞬表示されてしまう。
 */
export const POST: RequestHandler = async ({ request, locals, cookies }) => {
	if (!locals.user) redirect(303, '/');

	let confirm = '';
	try {
		confirm = String((await request.formData()).get('confirm') ?? '').trim();
	} catch {
		// ボディが無い/壊れている場合は確認失敗として扱う
	}
	const expected = locals.user.email ?? 'delete';

	if (confirm !== expected) redirect(303, '/account?confirm_error=1');

	const sessionId = cookies.get(SESSION_COOKIE);
	deleteAccount(locals.user.id);
	if (sessionId) deleteSession(sessionId);
	clearSessionCookie(cookies);

	redirect(303, '/?deleted=1');
};
