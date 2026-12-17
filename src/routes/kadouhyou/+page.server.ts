import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { configStatus } from '#lib/server/env.js';
import { sampleSummaries } from '#lib/worklog/sample.js';
import { rememberIntent } from '#lib/server/intent.js';

/**
 * 稼働表の LP。ログイン後の稼働表はトップにあるので、ログイン済みならそちらへ。
 * 見本は本番と同じ summarize を通す（表示用に数字を手で書くと実物と違うものを見せることになる）。
 */
export const load: PageServerLoad = ({ locals, url, cookies }) => {
	if (locals.user) redirect(303, '/');
	// 日報で入った人が稼働表の LP に来たら、こちらの人として扱い直す
	rememberIntent(cookies, 'kadouhyou', url.protocol === 'https:');
	return { config: configStatus(), sample: sampleSummaries() };
};
