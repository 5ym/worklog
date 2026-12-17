import { db, nowSec } from './db';
import { DEFAULT_DAY_START_MINUTES, isValidTimeZone } from '#lib/worklog/dates.js';
import {
	DEFAULT_BREAK_MINUTES,
	DEFAULT_PER_MSG_MINUTES,
	DEFAULT_TZ
} from '#lib/worklog/entitlement.js';

/**
 * 推定パラメータの既定値をユーザーごとに保存する。
 *
 * 稼働表を作るのは月1回なので、毎回打ち直させない。
 * 保存値は「生成時の既定」で、URL のクエリパラメータは従来どおり上書きできる
 * （試してから保存する流れを保つため）。
 */

export interface EstimationParams {
	breakMinutes: number;
	perMsgMinutes: number;
	tz: string;
	/** 稼働日の始まり（0時からの分）。5:00 なら 300。 */
	dayStartMinutes: number;
}

/** フォームからの保存用。稼働日の始まりは "05:00" 形式でも受ける。 */
export type EstimationInput = Omit<EstimationParams, 'dayStartMinutes'> & {
	dayStartMinutes: number | string;
};

export const GLOBAL_DEFAULTS: EstimationParams = {
	breakMinutes: DEFAULT_BREAK_MINUTES,
	perMsgMinutes: DEFAULT_PER_MSG_MINUTES,
	tz: DEFAULT_TZ,
	dayStartMinutes: DEFAULT_DAY_START_MINUTES
};

/** 分の入力を検証する。0〜24時間の範囲外や数値でないものは既定へ落とす。 */
export function sanitizeMinutes(raw: unknown, fallback: number): number {
	const n = Number(raw);
	return Number.isFinite(n) && n >= 0 && n <= 24 * 60 ? Math.round(n) : fallback;
}

/**
 * 時刻の入力を「0時からの分」にする。
 *
 * 画面は <input type="time"> なので "05:00" が飛んでくるが、URL には分で載ることもある
 * （既存のリンクを壊さないため両方受ける）。
 */
export function sanitizeMinutesOfDay(raw: unknown, fallback: number): number {
	if (typeof raw === 'string') {
		const m = raw.match(/^(\d{1,2}):(\d{2})$/);
		if (m) {
			const min = Number(m[1]) * 60 + Number(m[2]);
			return min >= 0 && min < 24 * 60 ? min : fallback;
		}
	}
	return sanitizeMinutes(raw, fallback);
}

/** 分を "05:00" に。<input type="time"> の value に使う。 */
export const toTimeInput = (min: number): string =>
	`${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

/** 不正なタイムゾーンは Intl が RangeError を投げるので、必ずここを通す。 */
export function sanitizeTimeZone(raw: unknown, fallback: string): string {
	const tz = typeof raw === 'string' ? raw.trim() : '';
	return tz && isValidTimeZone(tz) ? tz : fallback;
}

export function getSavedSettings(userId: string): EstimationParams | null {
	const row = db()
		.prepare(
			'SELECT break_minutes, per_msg_minutes, tz, day_start_minutes FROM user_settings WHERE user_id = ?'
		)
		.get(userId) as {
		break_minutes: number;
		per_msg_minutes: number;
		tz: string;
		day_start_minutes: number;
	} | null;

	if (!row) return null;
	return {
		breakMinutes: row.break_minutes,
		perMsgMinutes: row.per_msg_minutes,
		tz: row.tz,
		dayStartMinutes: row.day_start_minutes
	};
}

/** 保存値があればそれ、無ければ全体の既定値。 */
export function getEffectiveDefaults(userId: string): EstimationParams {
	return getSavedSettings(userId) ?? GLOBAL_DEFAULTS;
}

export function saveSettings(userId: string, params: EstimationInput): void {
	db()
		.prepare(
			`INSERT INTO user_settings
			   (user_id, break_minutes, per_msg_minutes, tz, day_start_minutes, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?)
			 ON CONFLICT (user_id)
			 DO UPDATE SET break_minutes = excluded.break_minutes,
			               per_msg_minutes = excluded.per_msg_minutes,
			               tz = excluded.tz,
			               day_start_minutes = excluded.day_start_minutes,
			               updated_at = excluded.updated_at`
		)
		.run(
			userId,
			sanitizeMinutes(params.breakMinutes, DEFAULT_BREAK_MINUTES),
			sanitizeMinutes(params.perMsgMinutes, DEFAULT_PER_MSG_MINUTES),
			sanitizeTimeZone(params.tz, DEFAULT_TZ),
			sanitizeMinutesOfDay(params.dayStartMinutes, DEFAULT_DAY_START_MINUTES),
			nowSec()
		);
}

export function clearSettings(userId: string): void {
	db().prepare('DELETE FROM user_settings WHERE user_id = ?').run(userId);
}
