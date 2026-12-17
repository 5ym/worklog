import type { DaySummary } from './summarize';

/**
 * 稼働表の時間を労基法の区分に割り振る。
 *
 * **出すのは時間の内訳だけ。割増率も金額も計算しない。**
 * 元になる稼働時間そのものが活動ログからの推定値なので、そこに 1.25 や 1.35 を掛けると
 * 「推定 × 率 = 金額」になり、下書きの域を超えて請求根拠のように見えてしまう。
 * 経理に出す前に本人が時間を直せる形（＝時間の内訳まで）で止める。
 *
 * 変形労働時間制・フレックス・裁量労働には対応しない。これらは清算期間の総枠で判定するため、
 * 日単位の内訳という形自体が合わない。該当する人はこの機能を使わない前提。
 */

/** 労基法32条2項: 1日8時間 */
export const DAILY_LEGAL_MINUTES = 8 * 60;
/** 労基法32条1項: 週40時間 */
export const WEEKLY_LEGAL_MINUTES = 40 * 60;
/** 労基法37条4項: 深夜は22時〜翌5時 */
export const NIGHT_START_MINUTE = 22 * 60;
export const NIGHT_END_MINUTE = 5 * 60;

export interface WorkRules {
	/** 所定労働時間（1日あたりの分）。契約上の労働時間で、8時間とは限らない。 */
	scheduledDailyMinutes: number;
	/** 法定休日の曜日。0=日曜。就業規則で定めがなければ日曜が通例。 */
	legalHolidayDow: number;
	/** 固定残業（みなし残業）の月あたり時間。0 なら固定残業なし。 */
	fixedOvertimeMinutes: number;
	/** 稼働表に内訳の列を出すか。必要ない人には出さない。 */
	enabled: boolean;
}

export const DEFAULT_WORK_RULES: WorkRules = {
	scheduledDailyMinutes: 8 * 60,
	legalHolidayDow: 0,
	fixedOvertimeMinutes: 0,
	enabled: false
};

export interface DayOvertime {
	date: string;
	workMin: number;
	/** 所定労働時間の範囲内 */
	scheduledMin: number;
	/** 法内残業。所定は超えたが法定（1日8時間・週40時間）の範囲内。 */
	withinLegalMin: number;
	/** 法定時間外。1日8時間超、または週40時間超。 */
	statutoryMin: number;
	/** 深夜（22:00〜翌5:00）。**上の3区分と重複する**（深夜割増は別枠で付くため）。 */
	nightMin: number;
	/** 法定休日労働。この日は他の区分に振らない（週40時間の計算にも入れない）。 */
	holidayMin: number;
	isLegalHoliday: boolean;
}

export interface OvertimeTotals {
	workMin: number;
	scheduledMin: number;
	withinLegalMin: number;
	statutoryMin: number;
	nightMin: number;
	holidayMin: number;
	/** 所定を超えた時間の合計（法内残業 + 法定時間外）。「残業」と言われたときの素朴な意味。 */
	overtimeMin: number;
	/** 固定残業の設定値（月あたり） */
	fixedOvertimeMinutes: number;
	/** 固定残業を超えた法定時間外。追加で申請する対象になる。 */
	beyondFixedMin: number;
	/** 固定残業の残り。使い切っていない場合のみ正。 */
	fixedRemainingMin: number;
}

export interface OvertimeReport {
	rules: WorkRules;
	days: DayOvertime[];
	totals: OvertimeTotals;
}

const toMinutes = (hm: string): number => {
	const [h, m] = hm.split(':').map(Number);
	return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
};

/** date は既にローカル日付なので、曜日は UTC として読めば tz の影響を受けない。 */
export function dayOfWeek(date: string): number {
	return new Date(`${date}T00:00:00Z`).getUTCDay();
}

/** 日曜起算の週キー。労基法の「週」は就業規則に定めがなければ日曜起算。 */
export function weekKey(date: string): string {
	const d = new Date(`${date}T00:00:00Z`);
	d.setUTCDate(d.getUTCDate() - d.getUTCDay());
	return d.toISOString().slice(0, 10);
}

/**
 * 稼働開始〜終了から休憩を抜いた、実際に働いていた時間帯。
 * 深夜帯との重なりを出すのに使う（合計時間だけでは 22 時以降かどうかが分からない）。
 */
export function workedIntervals(day: DaySummary): [number, number][] {
	const start = toMinutes(day.start);
	const end = toMinutes(day.end);
	const gaps = day.breaks
		.map((b) => [toMinutes(b.from), toMinutes(b.to)] as [number, number])
		.filter(([f, t]) => t > f)
		.sort((a, b) => a[0] - b[0]);

	const out: [number, number][] = [];
	let cursor = start;
	for (const [from, to] of gaps) {
		if (from > cursor) out.push([cursor, Math.min(from, end)]);
		cursor = Math.max(cursor, to);
	}
	if (cursor < end) out.push([cursor, end]);
	return out.filter(([a, b]) => b > a);
}

export function nightMinutes(intervals: [number, number][]): number {
	// 稼働日は 5:00 始まりで、深夜まで働いた日は 25:30 のように 24時を超えて表される。
	// そのため深夜帯は「当日の 22:00-24:00」だけでなく「翌 24:00-29:00」まで見る必要がある。
	// 稼働日の枠は最長24時間なので、2日分まで用意しておけば足りる。
	const bands: [number, number][] = [];
	for (let day = 0; day <= 1; day++) {
		bands.push([day * 1440, day * 1440 + NIGHT_END_MINUTE]);
		bands.push([day * 1440 + NIGHT_START_MINUTE, (day + 1) * 1440]);
	}

	let total = 0;
	for (const [a, b] of intervals) {
		for (const [c, d] of bands) total += Math.max(0, Math.min(b, d) - Math.max(a, c));
	}
	return total;
}

/**
 * 日ごとの内訳を出す。
 *
 * 週40時間の超過分は、その週の後ろの日から順に法定時間外へ回す。
 * 1日8時間を超えた分は既に法定時間外なので二重に数えない（週40時間の判定からも外す）。
 */
export function computeOvertime(summaries: DaySummary[], rules: WorkRules): OvertimeReport {
	const byWeek = new Map<string, number>(); // 週ごとの法定内労働時間の累計
	const days: DayOvertime[] = [];

	for (const day of [...summaries].sort((a, b) => a.date.localeCompare(b.date))) {
		const workMin = day.workMin;
		const night = Math.min(nightMinutes(workedIntervals(day)), workMin);
		const isLegalHoliday = dayOfWeek(day.date) === rules.legalHolidayDow;

		if (isLegalHoliday) {
			// 法定休日の労働は時間外とは別枠。週40時間の計算にも入れない。
			days.push({
				date: day.date,
				workMin,
				scheduledMin: 0,
				withinLegalMin: 0,
				statutoryMin: 0,
				nightMin: night,
				holidayMin: workMin,
				isLegalHoliday: true
			});
			continue;
		}

		const overDaily = Math.max(0, workMin - DAILY_LEGAL_MINUTES);
		const legalPart = workMin - overDaily; // 1日8時間以内の部分

		const before = byWeek.get(weekKey(day.date)) ?? 0;
		const after = before + legalPart;
		byWeek.set(weekKey(day.date), after);
		// 法定内の部分のうち、週40時間を超えた分
		const overWeekly =
			Math.max(0, after - WEEKLY_LEGAL_MINUTES) - Math.max(0, before - WEEKLY_LEGAL_MINUTES);

		let scheduled = Math.min(legalPart, rules.scheduledDailyMinutes);
		let withinLegal = legalPart - scheduled;

		// 週40時間超は法定時間外へ移す。法内残業から先に食う（所定内が先に消えるのは不自然）。
		const fromWithin = Math.min(withinLegal, overWeekly);
		withinLegal -= fromWithin;
		scheduled -= overWeekly - fromWithin;

		days.push({
			date: day.date,
			workMin,
			scheduledMin: scheduled,
			withinLegalMin: withinLegal,
			statutoryMin: overDaily + overWeekly,
			nightMin: night,
			holidayMin: 0,
			isLegalHoliday: false
		});
	}

	const sum = (pick: (d: DayOvertime) => number) => days.reduce((a, d) => a + pick(d), 0);
	const statutoryMin = sum((d) => d.statutoryMin);
	const withinLegalMin = sum((d) => d.withinLegalMin);

	return {
		rules,
		days,
		totals: {
			workMin: sum((d) => d.workMin),
			scheduledMin: sum((d) => d.scheduledMin),
			withinLegalMin,
			statutoryMin,
			nightMin: sum((d) => d.nightMin),
			holidayMin: sum((d) => d.holidayMin),
			overtimeMin: withinLegalMin + statutoryMin,
			fixedOvertimeMinutes: rules.fixedOvertimeMinutes,
			// 固定残業が充てられるのは法定時間外。深夜・法定休日の割増は別に付くのが原則なので含めない。
			beyondFixedMin: Math.max(0, statutoryMin - rules.fixedOvertimeMinutes),
			fixedRemainingMin: Math.max(0, rules.fixedOvertimeMinutes - statutoryMin)
		}
	};
}

/** 分を "12:30" 形式に。時間数が2桁を超えても壊さない（月合計で使う）。 */
export function fmtDuration(min: number): string {
	const sign = min < 0 ? '-' : '';
	const abs = Math.abs(Math.round(min));
	return `${sign}${Math.floor(abs / 60)}:${String(abs % 60).padStart(2, '0')}`;
}
