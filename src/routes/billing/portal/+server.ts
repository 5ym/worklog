import { redirect, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { createPortalUrl } from '#lib/server/billing.js';

export const POST: RequestHandler = async ({ locals, url }) => {
	if (!locals.user) redirect(303, '/');

	let portalUrl: string;
	try {
		portalUrl = await createPortalUrl(locals.user.id, url.origin);
	} catch (e) {
		error(500, e instanceof Error ? e.message : '請求ポータルを開けませんでした。');
	}

	redirect(303, portalUrl, { external: true });
};
