import { describe, expect, it } from 'bun:test';
import {
	addMonths,
	isValidTimeZone,
	clockHM,
	currentMonth,
	localDayEndEpoch,
	localDayStartEpoch,
	localParts,
	makeFormatter,
	monthBounds,
	previousMonth
} from './dates';

/**
 * E2E から到達できないものだけを残している。
 * 通常の経路（当月・先月の計算、月の日数、表示の整形）は e2e/flow.test.ts が実データで確認する。
 */

describe('E2E では踏めない暦の境界', () => {
	it('うるう年の2月末を出す（未来の月は UI から作れない）', () => {
		expect(monthBounds('2026-02').end).toBe('2026-02-28');
		expect(monthBounds('2028-02').end).toBe('2028-02-29');
	});

	it('年をまたいで月を足し引きできる', () => {
		expect(addMonths('2026-01', -1)).toBe('2025-12');
		expect(addMonths('2026-12', 1)).toBe('2027-01');
	});
});

describe('タイムゾーンの境界', () => {
	it('同じ瞬間でも tz によって月が変わる', () => {
		// 2025-12-31 16:00 UTC = 2026-01-01 01:00 JST
		const boundary = new Date('2025-12-31T16:00:00Z');

		expect(currentMonth(boundary, 'Asia/Tokyo')).toBe('2026-01');
		expect(currentMonth(boundary, 'UTC')).toBe('2025-12');
		expect(previousMonth(boundary, 'Asia/Tokyo')).toBe('2025-12');
	});

	it('分に丸める境界は30秒', () => {
		const fmt = makeFormatter('Asia/Tokyo');
		const at = (s: number) => Date.UTC(2026, 5, 1, 1, 0, s) / 1000; // 10:00:ss JST

		expect(clockHM(at(29), fmt)).toBe('10:00');
		expect(clockHM(at(30), fmt)).toBe('10:01');
	});
});

describe('日境界の探索', () => {
	it('23:59:59 のままだと丸めで翌日 0:00 になるので 30 秒引いている', () => {
		const fmt = makeFormatter('Asia/Tokyo');
		const near = Date.UTC(2026, 5, 15, 3, 0) / 1000; // 12:00 JST

		expect(clockHM(localDayStartEpoch(near, '2026-06-15', fmt), fmt)).toBe('0:00');
		expect(clockHM(localDayEndEpoch(near, '2026-06-15', fmt), fmt)).toBe('23:59');
	});

	it('DST の切り替わる日でも当日内に収まる', () => {
		// 2026-03-08 は米国の夏時間開始日（2:00 が 3:00 に飛ぶ）
		const fmt = makeFormatter('America/New_York');
		const near = Date.UTC(2026, 2, 8, 18, 0) / 1000; // 現地 14:00
		const start = localDayStartEpoch(near, '2026-03-08', fmt);
		const end = localDayEndEpoch(near, '2026-03-08', fmt);

		expect(localParts(start, fmt).date).toBe('2026-03-08');
		expect(localParts(end, fmt).date).toBe('2026-03-08');
		expect(clockHM(start, fmt)).toBe('0:00');
		expect(clockHM(end, fmt)).toBe('23:59');
	});
});

describe('isValidTimeZone', () => {
	it('不正なタイムゾーンを弾く（Intl が RangeError を投げるため）', () => {
		expect(isValidTimeZone('Asia/Tokyo')).toBe(true);
		expect(isValidTimeZone('UTC')).toBe(true);
		expect(isValidTimeZone('America/New_York')).toBe(true);
		expect(isValidTimeZone('garbage')).toBe(false);
		expect(isValidTimeZone('')).toBe(false);
		expect(isValidTimeZone('Asia/Nowhere')).toBe(false);
	});
});
