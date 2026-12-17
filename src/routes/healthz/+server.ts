import { json, text } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { db } from '#lib/server/db.js';

/** Kubernetes の liveness / readiness 用。DB に触れるところまで確認する。 */
export const GET: RequestHandler = () => {
	try {
		db().prepare('SELECT 1 AS ok').get();
		return json({ status: 'ok' });
	} catch (e) {
		console.error('[healthz]', e);
		return text('database unavailable', { status: 503 });
	}
};
