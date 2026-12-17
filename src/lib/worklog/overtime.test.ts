import { describe, expect, it } from 'bun:test';
import {
	computeOvertime,
	nightMinutes,
	workedIntervals,
	weekKey,
	DEFAULT_WORK_RULES,
	type WorkRules
} from './overtime';
import type { DaySummary } from './summarize';

/**
 * 労基法の区分けは E2E の表示からは検証しきれない（週40時間の按分や深夜の重なりは
 * 特定の日付の並びを作らないと出ない）。ここだけはユニットで固める。
 */

const day = (date: string, start: string, end: string, workMin: number, breaks: DaySummary['breaks'] = []): DaySummary => ({
	date,
	start,
	end,
	breaks,
	breakMin: 0,
	workMin,
	count: 1,
	sessions: 1,
	notes: [],
	notesOmitted: 0
});

// 2026-07-06 は月曜。週は日曜起算なので 2026-07-05(日) 始まり。
const MON = '2026-07-06';
const TUE = '2026-07-07';
const WED = '2026-07-08';
const THU = '2026-07-09';
const FRI = '2026-07-10';
const SAT = '2026-07-11';
const SUN = '2026-07-05';

const rules = (over: Partial<WorkRules> = {}): WorkRules => ({ ...DEFAULT_WORK_RULES, ...over });

describe('1日単位の区分', () => {
	it('所定8時間ちょうどなら残業は出ない', () => {
		const r = computeOvertime([day(MON, '9:00', '18:00', 480)], rules());
		expect(r.days[0]).toMatchObject({ scheduledMin: 480, withinLegalMin: 0, statutoryMin: 0 });
		expect(r.totals.overtimeMin).toBe(0);
	});

	it('1日8時間を超えた分は法定時間外になる', () => {
		const r = computeOvertime([day(MON, '9:00', '21:00', 660)], rules()); // 11時間
		expect(r.days[0].scheduledMin).toBe(480);
		expect(r.days[0].withinLegalMin).toBe(0);
		expect(r.days[0].statutoryMin).toBe(180);
	});

	it('所定7時間なら、7〜8時間の1時間は法内残業（法定時間外ではない）', () => {
		const r = computeOvertime([day(MON, '9:00', '18:00', 480)], rules({ scheduledDailyMinutes: 420 }));
		expect(r.days[0]).toMatchObject({ scheduledMin: 420, withinLegalMin: 60, statutoryMin: 0 });
		// 「残業」としては1時間だが、割増の要る法定時間外は0
		expect(r.totals.overtimeMin).toBe(60);
		expect(r.totals.statutoryMin).toBe(0);
	});
});

describe('週40時間', () => {
	it('1日8時間以内でも週40時間を超えたら法定時間外になる', () => {
		// 月〜土すべて8時間 = 48時間。40時間を超える8時間分が法定時間外。
		const days = [MON, TUE, WED, THU, FRI, SAT].map((d) => day(d, '9:00', '18:00', 480));
		const r = computeOvertime(days, rules());

		expect(r.totals.statutoryMin).toBe(480);
		// 超過は週の後ろの日に付く（金の途中で40時間に達する）
		expect(r.days[4].statutoryMin).toBe(0);
		expect(r.days[5].statutoryMin).toBe(480); // 土曜まるごと
	});

	it('1日8時間超として数えた分を週40時間の判定で二重に数えない', () => {
		// 月だけ10時間、火〜金は8時間 = 実働42時間。
		// 法定内としてカウントされるのは 8+8+8+8+8 = 40時間ちょうど → 週超過は0。
		const days = [
			day(MON, '9:00', '20:00', 600),
			...[TUE, WED, THU, FRI].map((d) => day(d, '9:00', '18:00', 480))
		];
		const r = computeOvertime(days, rules());

		expect(r.totals.statutoryMin).toBe(120); // 月曜の2時間だけ
	});

	it('週をまたぐと累計はリセットされる', () => {
		expect(weekKey(SUN)).toBe(SUN);
		expect(weekKey(SAT)).toBe(SUN);
		expect(weekKey('2026-07-12')).toBe('2026-07-12'); // 次の日曜
	});
});

describe('法定休日', () => {
	it('法定休日の労働は時間外と別枠になり、週40時間にも入れない', () => {
		// 日曜8時間 + 月〜金8時間 = 48時間だが、日曜は法定休日労働として分離される
		const days = [day(SUN, '9:00', '18:00', 480), ...[MON, TUE, WED, THU, FRI].map((d) => day(d, '9:00', '18:00', 480))];
		const r = computeOvertime(days, rules());

		expect(r.days[0]).toMatchObject({ isLegalHoliday: true, holidayMin: 480, statutoryMin: 0 });
		expect(r.totals.holidayMin).toBe(480);
		expect(r.totals.statutoryMin).toBe(0); // 平日は40時間ちょうど
	});

	it('法定休日の曜日を変えられる', () => {
		const r = computeOvertime([day(SAT, '9:00', '18:00', 480)], rules({ legalHolidayDow: 6 }));
		expect(r.days[0].isLegalHoliday).toBe(true);
	});
});

describe('深夜', () => {
	it('22時以降の時間を深夜として数える', () => {
		const r = computeOvertime([day(MON, '18:00', '23:30', 330)], rules());
		expect(r.days[0].nightMin).toBe(90); // 22:00-23:30
	});

	it('5時前の時間も深夜になる', () => {
		expect(nightMinutes([[180, 420]])).toBe(120); // 3:00-7:00 のうち 3:00-5:00
	});

	it('深夜は他の区分と重複して数える（割増が別に付くため）', () => {
		const r = computeOvertime([day(MON, '13:00', '23:00', 600)], rules());
		expect(r.days[0].statutoryMin).toBe(120); // 8時間超の2時間
		expect(r.days[0].nightMin).toBe(60); // 22:00-23:00
		// 合計は実働を超えない
		expect(r.days[0].scheduledMin + r.days[0].withinLegalMin + r.days[0].statutoryMin).toBe(600);
	});

	it('休憩をまたぐ稼働でも休憩中は深夜に数えない', () => {
		const d = day(MON, '20:00', '24:00', 180, [{ from: '22:00', to: '23:00' }]);
		expect(workedIntervals(d)).toEqual([
			[1200, 1320],
			[1380, 1440]
		]);
		expect(nightMinutes(workedIntervals(d))).toBe(60); // 23:00-24:00 のみ
	});
});

describe('固定残業', () => {
	it('固定残業の範囲内なら超過は出ない', () => {
		const r = computeOvertime([day(MON, '9:00', '20:00', 600)], rules({ fixedOvertimeMinutes: 20 * 60 }));
		expect(r.totals.statutoryMin).toBe(120);
		expect(r.totals.beyondFixedMin).toBe(0);
		expect(r.totals.fixedRemainingMin).toBe(20 * 60 - 120);
	});

	it('固定残業を超えた分だけを超過として出す', () => {
		const days = [MON, TUE, WED, THU, FRI].map((d) => day(d, '9:00', '21:00', 660)); // 各3時間超過
		const r = computeOvertime(days, rules({ fixedOvertimeMinutes: 10 * 60 }));

		expect(r.totals.statutoryMin).toBe(900); // 15時間
		expect(r.totals.beyondFixedMin).toBe(300); // 5時間
		expect(r.totals.fixedRemainingMin).toBe(0);
	});
});

describe('稼働日が24時をまたぐ場合', () => {
	it('24時以降の表記でも深夜として数える', () => {
		// 22:00〜25:30 の稼働（稼働日は 5:00 始まりなので同じ行に載る）
		const d = day(MON, '22:00', '25:30', 210);
		expect(workedIntervals(d)).toEqual([[1320, 1530]]);
		// 22:00-24:00 と 24:00-25:30 の両方が深夜
		expect(nightMinutes(workedIntervals(d))).toBe(210);
	});

	it('翌朝5時を過ぎた分は深夜に数えない', () => {
		// 26:00〜30:00 = 翌 2:00〜6:00。深夜は 5:00 まで。
		expect(nightMinutes([[26 * 60, 30 * 60]])).toBe(180);
	});
});
