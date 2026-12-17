import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { clearSettings, saveSettings } from '#lib/server/settings.js';
import { localPath } from '#lib/server/local-path.js';

/**
 * 推定パラメータの既定値を保存・解除する。
 *
 * フォームアクションではなく +server.ts なのは、確実に 303 を返したいため。
 * アクションからの redirect は非 JS のフォーム送信では 200 でページが再描画される。
 */
export const POST: RequestHandler = async ({ request, locals }) => {
	if (!locals.user) redirect(303, '/');

	const form = await request.formData();
	const target = localPath(String(form.get('next') ?? '/')) ?? '/';

	if (form.get('reset')) {
		clearSettings(locals.user.id);
		redirect(303, withFlag(target, 'defaults=reset'));
	}

	// 値の検証は saveSettings 側で行う（不正な分・タイムゾーンは既定へ落ちる）
	saveSettings(locals.user.id, {
		breakMinutes: Number(form.get('break')),
		perMsgMinutes: Number(form.get('perMsg')),
		tz: String(form.get('tz') ?? ''),
		// "05:00" でも分の数値でも受ける（saveSettings 側で正規化する）
		dayStartMinutes: String(form.get('dayStart') ?? '')
	});

	redirect(303, withFlag(target, 'defaults=saved'));
};

const withFlag = (path: string, flag: string) =>
	`${path}${path.includes('?') ? '&' : '?'}${flag}`;
