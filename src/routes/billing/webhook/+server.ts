import { json, text } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { handleWebhook } from '#lib/server/billing.js';

/**
 * Stripe webhook。署名検証に生のリクエストボディが必要なので request.text() を使う。
 * Content-Type が application/json なので SvelteKit の CSRF チェックには当たらない。
 *
 * エンドポイントに登録するイベント:
 *   checkout.session.completed
 *   customer.subscription.created / updated / deleted
 */
export const POST: RequestHandler = async ({ request }) => {
	const signature = request.headers.get('stripe-signature');
	if (!signature) return text('missing stripe-signature', { status: 400 });

	const rawBody = await request.text();

	try {
		const result = await handleWebhook(rawBody, signature);
		return json({ received: true, result });
	} catch (e) {
		// 署名不正は 400 を返す。500 を返すと Stripe が延々と再送してくる。
		const message = e instanceof Error ? e.message : String(e);
		console.error('[stripe webhook]', message);
		return text(`webhook error: ${message}`, { status: 400 });
	}
};
