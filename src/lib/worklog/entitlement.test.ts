import { describe, expect, it } from 'bun:test';
import {
	checkMonthAccess,
	connectionLimit,
	freeMonthFloor,
	usableConnectionIds
} from './entitlement';

const TZ = 'Asia/Tokyo';
/** 2026-07-30 12:00 JST。当月 = 2026-07、Free の下限 = 2026-06 */
const now = new Date('2026-07-30T03:00:00Z');

const access = (plan: 'free' | 'pro', month: string, enforce = true) =>
	checkMonthAccess({ plan, month, now, tz: TZ, enforce });

describe('freeMonthFloor', () => {
	it('今月+先月の2ヶ月ぶんを開ける', () => {
		expect(freeMonthFloor(now, TZ)).toBe('2026-06');
	});

	it('年をまたぐ', () => {
		expect(freeMonthFloor(new Date('2026-01-15T03:00:00Z'), TZ)).toBe('2025-12');
	});

	it('タイムゾーンで境界が動く', () => {
		// 2026-07-31 16:00 UTC = 2026-08-01 01:00 JST
		const boundary = new Date('2026-07-31T16:00:00Z');
		expect(freeMonthFloor(boundary, 'Asia/Tokyo')).toBe('2026-07');
		expect(freeMonthFloor(boundary, 'UTC')).toBe('2026-06');
	});
});

describe('checkMonthAccess', () => {
	it('Free は今月と先月を作れる', () => {
		expect(access('free', '2026-07').allowed).toBe(true);
		expect(access('free', '2026-06').allowed).toBe(true);
	});

	it('Free は先月より前を作れない', () => {
		const r = access('free', '2026-05');

		expect(r.allowed).toBe(false);
		expect(r.future).toBe(false);
		expect(r.floor).toBe('2026-06'); // paywall 画面に出す下限
	});

	it('Pro は全期間を作れる', () => {
		expect(access('pro', '2026-05').allowed).toBe(true);
		expect(access('pro', '2020-01').allowed).toBe(true);
	});

	it('未来の月は Pro でも作れない', () => {
		for (const plan of ['free', 'pro'] as const) {
			const r = access(plan, '2026-08');
			expect(r.allowed).toBe(false);
			expect(r.future).toBe(true);
		}
	});

	it('enforce=false なら Free でも全期間を開ける(早期利用期間)', () => {
		expect(access('free', '2020-01', false).allowed).toBe(true);
		// ただし未来は開かない(データが存在しないため)
		expect(access('free', '2026-08', false).allowed).toBe(false);
	});

	it('wouldBeLocked は制限を外しても立つ(計測を落とさないため)', () => {
		// 早期利用期間: 通すが「本来ロックだった」ことは記録できる
		expect(access('free', '2026-05', false)).toMatchObject({
			allowed: true,
			wouldBeLocked: true
		});

		// 制限あり: 通さない
		expect(access('free', '2026-05', true)).toMatchObject({
			allowed: false,
			wouldBeLocked: true
		});

		// Free の範囲内、Pro、未来はいずれも計測対象にしない
		expect(access('free', '2026-06', false).wouldBeLocked).toBe(false);
		expect(access('pro', '2020-01', false).wouldBeLocked).toBe(false);
		expect(access('free', '2026-08', false).wouldBeLocked).toBe(false);
	});
});

describe('連携数の上限', () => {
	const conns = [
		{ id: 'c3', createdAt: 300 },
		{ id: 'c1', createdAt: 100 },
		{ id: 'c2', createdAt: 200 }
	];

	it('Free は1つまで、Pro と早期利用期間は無制限', () => {
		expect(connectionLimit('free', true)).toBe(1);
		expect(connectionLimit('pro', true)).toBe(Infinity);
		expect(connectionLimit('free', false)).toBe(Infinity);
	});

	it('上限を超えた分は落とすが、残すのは古いほう', () => {
		// 早期利用期間に3つ繋いだ人が制限開始で全部使えなくなるのは筋が悪い。
		// 最初に繋いだ本命が生き残る。
		expect(usableConnectionIds('free', true, conns)).toEqual(new Set(['c1']));
	});

	it('Pro なら全部使える（連携は消していないのでそのまま戻る）', () => {
		expect(usableConnectionIds('pro', true, conns)).toEqual(new Set(['c1', 'c2', 'c3']));
		expect(usableConnectionIds('free', false, conns)).toEqual(new Set(['c1', 'c2', 'c3']));
	});

	it('作成日時が同じでも結果が揺れない', () => {
		const same = [
			{ id: 'b', createdAt: 100 },
			{ id: 'a', createdAt: 100 }
		];
		expect(usableConnectionIds('free', true, same)).toEqual(new Set(['a']));
	});
});
