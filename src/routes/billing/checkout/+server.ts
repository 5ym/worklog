import { redirect, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { createCheckoutUrl } from '#lib/server/billing.js';
import { localPath } from '#lib/server/local-path.js';

/** フォーム以外から叩かれてボディが無いこともあるので、パースの失敗は無視する。 */
async function readNext(request: Request): Promise<string | undefined> {
	try {
		const form = await request.formData();
		const next = form.get('next');
		return typeof next === 'string' ? localPath(next) : undefined;
	} catch {
		return undefined;
	}
}

export const POST: RequestHandler = async ({ locals, request, url }) => {
	if (!locals.user) redirect(303, '/');

	const next = await readNext(request);

	let checkoutUrl: string;
	try {
		checkoutUrl = await createCheckoutUrl(locals.user.id, locals.user.email, url.origin, next);
	} catch (e) {
		error(500, e instanceof Error ? e.message : '決済ページを開けませんでした。');
	}

	redirect(303, checkoutUrl, { external: true });
};
