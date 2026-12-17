import { db, nowSec } from './db';
import { DEFAULT_WORK_RULES, type WorkRules } from '#lib/worklog/overtime.js';

/**
 * 労務条件（所定労働時間・法定休日・固定残業）の保存。
 *
 * 推定パラメータ（#lib/server/settings.ts）とテーブルを分けている。あちらは
 * 全体の既定値を決めるために分布を集計する対象で、こちらは個々の契約条件なので
 * 集計する意味がなく、混ぜると「既定のまま使っている人」の行まで作られてしまう。
 */

interface Row {
	scheduled_daily_minutes: number;
	legal_holiday_dow: number;
	fixed_overtime_minutes: number;
	enabled: number;
}

/** 0〜24時間の範囲に収める。範囲外や数値でないものは既定へ。 */
export function sanitizeWorkMinutes(raw: unknown, fallback: number, max = 24 * 60): number {
	const n = Number(raw);
	return Number.isFinite(n) && n >= 0 && n <= max ? Math.round(n) : fallback;
}

/** 曜日は 0〜6 のみ。 */
export function sanitizeDow(raw: unknown, fallback: number): number {
	const n = Number(raw);
	return Number.isInteger(n) && n >= 0 && n <= 6 ? n : fallback;
}

export function getWorkRules(userId: string): WorkRules {
	const row = db()
		.prepare(
			`SELECT scheduled_daily_minutes, legal_holiday_dow, fixed_overtime_minutes, enabled
			 FROM work_rules WHERE user_id = ?`
		)
		.get(userId) as Row | null;

	if (!row) return DEFAULT_WORK_RULES;
	return {
		scheduledDailyMinutes: row.scheduled_daily_minutes,
		legalHolidayDow: row.legal_holiday_dow,
		// 固定残業は月あたりなので上限を広く取る（24時間ではなく月の労働時間の桁）
		fixedOvertimeMinutes: row.fixed_overtime_minutes,
		enabled: Boolean(row.enabled)
	};
}

/** 固定残業は月あたりの時間なので、日の上限（24時間）ではなく月の現実的な上限で丸める。 */
export const MAX_FIXED_OVERTIME_MINUTES = 200 * 60;

export function saveWorkRules(userId: string, rules: WorkRules): void {
	db()
		.prepare(
			`INSERT INTO work_rules
			   (user_id, scheduled_daily_minutes, legal_holiday_dow, fixed_overtime_minutes, enabled, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?)
			 ON CONFLICT (user_id) DO UPDATE SET
			   scheduled_daily_minutes = excluded.scheduled_daily_minutes,
			   legal_holiday_dow = excluded.legal_holiday_dow,
			   fixed_overtime_minutes = excluded.fixed_overtime_minutes,
			   enabled = excluded.enabled,
			   updated_at = excluded.updated_at`
		)
		.run(
			userId,
			sanitizeWorkMinutes(rules.scheduledDailyMinutes, DEFAULT_WORK_RULES.scheduledDailyMinutes),
			sanitizeDow(rules.legalHolidayDow, DEFAULT_WORK_RULES.legalHolidayDow),
			sanitizeWorkMinutes(rules.fixedOvertimeMinutes, 0, MAX_FIXED_OVERTIME_MINUTES),
			rules.enabled ? 1 : 0,
			nowSec()
		);
}

export function clearWorkRules(userId: string): void {
	db().prepare('DELETE FROM work_rules WHERE user_id = ?').run(userId);
}
