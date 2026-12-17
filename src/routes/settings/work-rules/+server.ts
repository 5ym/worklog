import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { clearWorkRules, saveWorkRules } from '#lib/server/work-rules.js';
import { localPath } from '#lib/server/local-path.js';

/**
 * 残業の内訳に使う労務条件を保存・解除する。
 *
 * +server.ts なのは /settings/defaults と同じ理由（フォームアクションの redirect は
 * 非 JS の送信で 200 になり、リロードで再送信されてしまう）。
 */
export const POST: RequestHandler = async ({ request, locals }) => {
	if (!locals.user) redirect(303, '/');

	const form = await request.formData();
	const target = localPath(String(form.get('next') ?? '/')) ?? '/';

	if (form.get('reset')) {
		clearWorkRules(locals.user.id);
		redirect(303, withFlag(target, 'rules=reset'));
	}

	// 値の検証は saveWorkRules 側で行う（範囲外は既定へ落ちる）
	saveWorkRules(locals.user.id, {
		scheduledDailyMinutes: Number(form.get('scheduled')),
		legalHolidayDow: Number(form.get('holidayDow')),
		fixedOvertimeMinutes: Number(form.get('fixed')),
		enabled: Boolean(form.get('enabled'))
	});

	redirect(303, withFlag(target, 'rules=saved'));
};

const withFlag = (path: string, flag: string) => `${path}${path.includes('?') ? '&' : '?'}${flag}`;
