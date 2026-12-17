// ---------- 日付・タイムゾーンヘルパー ----------
// 出自: cli/lib/dates.ts (CLI 廃止に伴いこちらを正とする)

export function addDays(dateStr: string, n: number): string {
	const d = new Date(dateStr + 'T00:00:00Z');
	d.setUTCDate(d.getUTCDate() + n);
	return d.toISOString().slice(0, 10);
}

/** 取得する期間（両端を含む暦日）。月の稼働表は月初〜月末、日報は1日だけ。 */
export interface DateRange {
	start: string;
	end: string;
}

/** "2026-07" → { start: "2026-07-01", end: "2026-07-31" } */
export function monthBounds(month: string): DateRange {
	const [y, m] = month.split('-').map(Number);
	const start = `${month}-01`;
	const end = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); // 翌月0日 = 当月末日
	return { start, end };
}

/**
 * Intl が受け付けるタイムゾーンか。
 * 不正な値をそのまま makeFormatter に渡すと RangeError で落ちるので、入力の検証に使う。
 */
export function isValidTimeZone(tz: string): boolean {
	try {
		new Intl.DateTimeFormat('en-CA', { timeZone: tz });
		return true;
	} catch {
		return false;
	}
}

export function makeFormatter(tz: string): Intl.DateTimeFormat {
	return new Intl.DateTimeFormat('en-CA', {
		timeZone: tz,
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
		hour: '2-digit',
		minute: '2-digit',
		second: '2-digit',
		hour12: false
	});
}

/** epoch秒 → { date: "YYYY-MM-DD", time: "HH:MM:SS" } (指定タイムゾーン) */
export function localParts(
	epochSec: number,
	fmt: Intl.DateTimeFormat
): { date: string; time: string } {
	const parts = fmt.formatToParts(new Date(epochSec * 1000));
	const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
	let hour = get('hour');
	if (hour === '24') hour = '00';
	return {
		date: `${get('year')}-${get('month')}-${get('day')}`,
		time: `${hour}:${get('minute')}:${get('second')}`
	};
}

/** 分 → "H:MM" */
export function fmtHM(min: number): string {
	const h = Math.floor(min / 60);
	const m = min % 60;
	return `${h}:${String(m).padStart(2, '0')}`;
}

/** epoch秒 → 分に丸めた時刻文字列 "H:MM" (指定タイムゾーン, 先頭ゼロなし) */
export function clockHM(epochSec: number, fmt: Intl.DateTimeFormat): string {
	const rounded = Math.round(epochSec / 60) * 60;
	const [h, m] = localParts(rounded, fmt).time.split(':');
	return `${Number(h)}:${m}`;
}

/**
 * 稼働日の始まりの時刻（0時からの分）。既定は 5:00。
 *
 * 暦日で切ると、深夜まで働いた人の稼働が2日に割れる。実データでは
 * 「0:58 開始・休憩14:05（1:13〜7:46）」という行が出た。14時間の休憩は睡眠であって
 * 休憩ではなく、稼働表としてそのまま提出できない。
 *
 * 5:00 にしているのは、始発が動き出す時刻より前は「前日の続き」と見るのが自然なため。
 */
export const DEFAULT_DAY_START_MINUTES = 5 * 60;

/**
 * その時刻が属する「稼働日」。dayStartMinutes より前は前日に寄せる。
 * 単純に時刻をずらしてから暦日を取れば済む（DST も Intl 側が吸収する）。
 */
export function workDate(
	epochSec: number,
	fmt: Intl.DateTimeFormat,
	dayStartMinutes: number
): string {
	return localParts(epochSec - dayStartMinutes * 60, fmt).date;
}

/**
 * 稼働日をまたいだ時刻を 25:30 のように 24時以降で表示する。
 *
 * 日本の稼働表では一般的な書き方で、スプレッドシートも時間量として解釈できる。
 * 24:00 で頭打ちにすると、深夜まで働いた日の 終了 が 開始 より小さくなり、
 * 貼り付け先の「終了 - 開始」が壊れる。
 */
export function clockHMFrom(epochSec: number, dayBaseEpoch: number, dayStartMinutes: number): string {
	const min = Math.round((epochSec - dayBaseEpoch) / 60) + dayStartMinutes;
	return `${Math.floor(min / 60)}:${String(((min % 60) + 60) % 60).padStart(2, '0')}`;
}

/** date(YYYY-MM-DD, tz基準) の 00:00:00 に対応するepoch秒を2分探索で求める。nearTsはその日付内の既知の時刻。 */
export function localDayStartEpoch(
	nearTs: number,
	date: string,
	fmt: Intl.DateTimeFormat
): number {
	let lo = nearTs - 26 * 3600; // 26時間: DSTがあっても確実に前日に届く安全マージン
	let hi = nearTs; // 不変条件: localParts(hi).date === date
	while (hi - lo > 1) {
		const mid = Math.floor((lo + hi) / 2);
		if (localParts(mid, fmt).date === date) hi = mid;
		else lo = mid;
	}
	return hi;
}

/**
 * date(YYYY-MM-DD, tz基準) の 23:59:59 に対応するepoch秒を2分探索で求める。nearTsはその日付内の既知の時刻。
 * 呼び出し側は clockHM で分単位に丸める(Math.round)ため、59秒のまま返すと丸めで翌日 0:00 に
 * 繰り上がってしまう。30秒引いて 23:59:29 相当にし、必ず 23:59 側に丸まるようにする。
 */
export function localDayEndEpoch(nearTs: number, date: string, fmt: Intl.DateTimeFormat): number {
	let lo = nearTs; // 不変条件: localParts(lo).date === date
	let hi = nearTs + 26 * 3600;
	while (hi - lo > 1) {
		const mid = Math.ceil((lo + hi) / 2);
		if (localParts(mid, fmt).date === date) lo = mid;
		else hi = mid;
	}
	return lo - 30;
}

/** tz 基準の当月を "YYYY-MM" で返す。 */
export function currentMonth(now: Date, tz: string): string {
	const { date } = localParts(Math.floor(now.getTime() / 1000), makeFormatter(tz));
	return date.slice(0, 7);
}

/** "YYYY-MM" に n ヶ月足す(負数で戻る)。 */
export function addMonths(month: string, n: number): string {
	const [y, m] = month.split('-').map(Number);
	return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
}

/** tz 基準の前月。ダッシュボードの既定値(=先月の稼働表)に使う。 */
export function previousMonth(now: Date, tz: string): string {
	return addMonths(currentMonth(now, tz), -1);
}

/** "2026-07" を tz 基準の今月と比較して、未来の月なら false */
export function isValidMonth(month: string): boolean {
	return /^\d{4}-(0[1-9]|1[0-2])$/.test(month);
}
