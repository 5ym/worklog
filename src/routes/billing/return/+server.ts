import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { syncFromCheckoutSession } from '#lib/server/billing.js';
import { notifyError } from '#lib/server/notify.js';
import { localPath } from '#lib/server/local-path.js';

/**
 * Checkout の success_url。webhook より先に戻ってくることがあるので、
 * ここで一度 Stripe に直接問い合わせて反映してから画面に返す。
 * (webhook が本流。ここは「まだ Free に見える」のを防ぐための保険)
 */
export const GET: RequestHandler = async ({ url, locals }) => {
	if (!locals.user) redirect(303, '/');

	const sessionId = url.searchParams.get('session_id');
	if (sessionId) {
		try {
			await syncFromCheckoutSession(sessionId);
		} catch (e) {
			// 失敗しても webhook 側で反映されるので画面は止めない。ただし黙って落ちるのは困る
			notifyError('Checkout 復帰時の同期に失敗', e, `session=${sessionId}`);
		}
	}

	redirect(303, localPath(url.searchParams.get('next')) ?? '/account?upgraded=1');
};
