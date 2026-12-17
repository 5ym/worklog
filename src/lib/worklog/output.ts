import type { DayNote, DaySummary } from './summarize';
import { addDays, monthBounds, fmtHM } from './dates';
import type { OvertimeReport } from './overtime';
import { SOURCES } from '../sources';

/** ソース名を頭に付ける。`UZone` だけでは GitHub なのか Backlog なのか読めない。 */
const KIND_LABEL = new Map(SOURCES.map((s) => [s.kind, s.label] as const));
const withSource = (n: DayNote): string => `${KIND_LABEL.get(n.kind) ?? n.kind} ${n.name}`;

// 出自: cli/lib/output.ts (CLI 廃止に伴いこちらを正とする)

// ---------- 確認用CSV出力 ----------

/** その日の作業の材料。作業内容の欄を埋めるためのもので、時間の計算には関与しない。 */
const notesText = (s: DaySummary): string =>
	s.notes.length === 0
		? ''
		: s.notes.map((n) => (n.count > 1 ? `${withSource(n)}(${n.count})` : withSource(n))).join(' / ') +
			(s.notesOmitted > 0 ? ` ほか${s.notesOmitted}件` : '');

/**
 * overtime を渡すと労基法の区分（所定内・法内残業・法定時間外・深夜・法定休日）の列が増える。
 * 貼り付け用 TSV には足さない（あちらは列の位置が決め打ちなので、増やすと既存の貼り先が壊れる）。
 */
export function toCsv(summaries: DaySummary[], overtime?: OvertimeReport): string {
	const OT_HEADER = ['所定内', '法内残業', '法定時間外', '深夜', '法定休日'];
	const byDate = new Map((overtime?.days ?? []).map((d) => [d.date, d] as const));
	const otCells = (date: string) => {
		if (!overtime) return [];
		const d = byDate.get(date);
		if (!d) return OT_HEADER.map(() => '');
		return [d.scheduledMin, d.withinLegalMin, d.statutoryMin, d.nightMin, d.holidayMin].map(fmtHM);
	};

	const header = [
		'日付',
		'稼働開始',
		'稼働終了',
		'休憩回数',
		'休憩合計',
		'実働時間',
		'イベント数',
		'作業の材料',
		'休憩時間帯',
		...(overtime ? OT_HEADER : [])
	];
	const rows = summaries.map((s) => [
		s.date,
		s.start,
		s.end,
		String(s.breaks.length),
		fmtHM(s.breakMin),
		fmtHM(s.workMin),
		String(s.count),
		notesText(s),
		s.breaks.map((b) => `${b.from}-${b.to}`).join(' / '),
		...otCells(s.date)
	]);

	const totalBreak = summaries.reduce((a, s) => a + s.breakMin, 0);
	const totalWork = summaries.reduce((a, s) => a + s.workMin, 0);
	const totalCount = summaries.reduce((a, s) => a + s.count, 0);
	const totalBreakCount = summaries.reduce((a, s) => a + s.breaks.length, 0);
	rows.push([
		'合計',
		'',
		'',
		String(totalBreakCount),
		fmtHM(totalBreak),
		fmtHM(totalWork),
		String(totalCount),
		'',
		'',
		...(overtime
			? [
					overtime.totals.scheduledMin,
					overtime.totals.withinLegalMin,
					overtime.totals.statutoryMin,
					overtime.totals.nightMin,
					overtime.totals.holidayMin
				].map(fmtHM)
			: [])
	]);

	const escape = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
	return [header, ...rows].map((r) => r.map(escape).join(',')).join('\n') + '\n';
}

// ---------- スプレッドシート貼り付け用TSV出力 ----------

/**
 * 月の全日分を1行ずつ並べる。**行の位置がそのまま日付になる**のが貼り付け出力の要点で、
 * 活動が無い日も空行で埋める。これで貼り先の1日目のセルに貼るだけで日付が揃う。
 */
function eachDay(summaries: DaySummary[], month: string, cell: (s?: DaySummary) => string): string {
	const byDate = new Map(summaries.map((s) => [s.date, s] as const));
	const { start, end } = monthBounds(month);

	const lines: string[] = [];
	for (let date = start; date <= end; date = addDays(date, 1)) lines.push(cell(byDate.get(date)));
	return lines.join('\n') + '\n';
}

/**
 * スプレッドシートへ直接貼り付けるための3列(稼働開始/稼働終了/休憩合計)TSV。
 * ヘッダ・合計行なし、月の全日分を1行ずつ(活動が無い日は空行)出力するので、
 * スプレッドシート側のA1(1日目の行)にそのまま貼り付けられる。
 */
export function toPasteTsv(summaries: DaySummary[], month: string): string {
	return eachDay(summaries, month, (s) =>
		s ? `${s.start}\t${s.end}\t${fmtHM(s.breakMin)}` : '\t\t'
	);
}

/**
 * 「業務内容」欄に貼り付けるための**1列**TSV。
 *
 * 常駐先の稼働表は時刻の列と作業内容の列が離れていることが多く（あいだに
 * 「業務項目」のような欄が入る）、3列の貼り付けと同時には入れられない。
 * 列を分けて別々に貼れるようにする。行の位置は3列版と揃えてあるので、
 * 同じ行から貼れば日付がずれない。
 *
 * ## 件数を出さない
 *
 * 画面と CSV は「UZone 7件」のように件数を添えるが、ここでは名前だけにする。
 * **提出先の人が読む欄**なので、投稿数やコミット数は説明ではなく雑音になる。
 *
 * ## 1セルの中で箇条書きにする
 *
 * 「・」を頭に付けて**改行で区切る**。読点で繋ぐと、案件名に "/" や "-" が入るぶん
 * どこまでが1件か読めない（リポジトリ名は `org/repo` の形）。
 *
 * セルの中の改行は**行の区切りと同じ文字**なので、そのまま出すと日付が1行ずつずれる。
 * TSV の引用符で囲んで「これは1つのセル」と示す — スプレッドシート側は貼り付けの
 * 解析でここを見るので、囲みさえすれば複数行のセルとして入る。
 */
export function toNotesTsv(summaries: DaySummary[], month: string): string {
	return eachDay(summaries, month, (s) => (s ? tsvField(notesPlain(s)) : ''));
}

/** 1日分の業務内容。1件1行の箇条書き。TSV だけでなく Excel 出力のセルにも使う。 */
export function notesPlain(s: DaySummary): string {
	const names = s.notes
		.map((n) => withSource(n).replace(/[\t\r\n]+/g, ' ').trim())
		.filter(Boolean);
	if (s.notesOmitted > 0) names.push(`ほか${s.notesOmitted}件`);
	return names.map((name) => `・${name}`).join('\n');
}

/**
 * 1セル分を TSV の値にする。
 *
 * 改行・タブ・引用符を含むなら囲む。**囲み忘れると行がずれて日付が狂う**ので、
 * 判定は値の中身だけで決める（箇条書きかどうかでは決めない）。
 */
function tsvField(value: string): string {
	return /["\t\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}
