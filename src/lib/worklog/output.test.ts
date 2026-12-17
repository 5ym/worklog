import { describe, expect, it } from 'bun:test';
import { toCsv, toNotesTsv, toPasteTsv } from './output';
import type { DayNote, DaySummary } from './summarize';

/**
 * 通常の出力内容は E2E（e2e/flow.test.ts）が実データで確認しているので、
 * ここには E2E から作れないものだけを残している。
 */

const day = (over: Partial<DaySummary> = {}): DaySummary => ({
	date: '2026-06-01',
	start: '9:53',
	end: '18:08',
	breaks: [{ from: '12:08', to: '12:53' }],
	breakMin: 45,
	workMin: 450,
	count: 12,
	sessions: 2,
	notes: [],
	notesOmitted: 0,
	...over
});

/** 末尾の改行だけを落とす。trimEnd() は使えない — 空行が "\t\t" なので刈り取られる。 */
const rows = (text: string) => text.split('\n').slice(0, -1);

describe('CSV', () => {
	it('カンマと引用符をエスケープする（実データでは作りにくい入力）', () => {
		expect(toCsv([day({ breaks: [{ from: 'a,b', to: 'c"d' }] })])).toContain('"a,b-c""d"');
	});

	it('稼働が無くても合計行だけは出す（500 にしない）', () => {
		const r = rows(toCsv([]));

		expect(r).toHaveLength(2);
		expect(r[1]).toBe('合計,,,0,0:00,0:00,0,,'); // 作業の材料の列が増えた分
	});
});

describe('貼り付け用 TSV', () => {
	it('行数が月の日数と一致する（貼り付け位置の正しさそのもの）', () => {
		// うるう年の2月は未来の月なので UI からは到達できない
		expect(rows(toPasteTsv([], '2026-02'))).toHaveLength(28);
		expect(rows(toPasteTsv([], '2028-02'))).toHaveLength(29);
		expect(rows(toPasteTsv([], '2026-07'))).toHaveLength(31);
	});

	it('対象月以外の稼働を混ぜない', () => {
		const r = rows(toPasteTsv([day({ date: '2026-05-10' })], '2026-06'));

		expect(r).toHaveLength(30);
		expect(r.every((l) => l === '\t\t')).toBe(true);
	});
});

/**
 * 引用符の外の改行だけで行を分ける。スプレッドシートが貼り付けを解析するときと同じ見方で、
 * **ここがずれると日付がずれる**（セルの中の改行を行の区切りと取り違える）。
 */
const tsvRows = (text: string) => {
	const out: string[] = [];
	let cur = '';
	let quoted = false;
	for (const ch of text) {
		if (ch === '"') quoted = !quoted;
		else if (ch === '\n' && !quoted) {
			out.push(cur);
			cur = '';
			continue;
		}
		cur += ch;
	}
	return out;
};

describe('業務内容の1列 TSV', () => {
	const notes: DayNote[] = [
		{ name: 'org/billing-api', count: 7, kind: 'github' },
		{ name: '#dev-team', count: 3, kind: 'slack' }
	];

	it('複数行のセルでも行の位置が3列版と揃う（同じ行から貼るので、ずれると日付が狂う）', () => {
		const summaries = [day({ date: '2026-06-03', notes })];

		expect(tsvRows(toNotesTsv(summaries, '2026-06'))).toHaveLength(
			rows(toPasteTsv(summaries, '2026-06')).length
		);
	});

	it('1セルの中で箇条書きにする（引用符で囲まないと行がずれる）', () => {
		const line = tsvRows(toNotesTsv([day({ notes })], '2026-06'))[0];

		// 件数は出さない。提出先の人が読む欄なので投稿数は雑音になる
		// ソース名を頭に付ける。`org/billing-api` だけでは GitHub なのか読めない
		expect(line).toBe('"・GitHub org/billing-api\n・Slack #dev-team"');
	});

	it('1件だけなら囲まない（改行が無いので囲む理由が無い）', () => {
		const one: DayNote[] = [{ name: 'A', count: 1, kind: 'slack' }];
		const line = tsvRows(toNotesTsv([day({ notes: one })], '2026-06'))[0];

		expect(line).toBe('・Slack A');
	});

	it('切り捨てた分は件数で残す（黙って減らさない）', () => {
		const one: DayNote[] = [{ name: 'A', count: 1, kind: 'slack' }];
		const line = tsvRows(toNotesTsv([day({ notes: one, notesOmitted: 4 })], '2026-06'))[0];

		expect(line).toBe('"・Slack A\n・ほか4件"');
	});

	it('見出しの中の引用符・タブ・改行がセルを壊さない', () => {
		const broken: DayNote[] = [{ name: 'fix: "引用符"\tと\n改行', count: 1, kind: 'github' }];
		const line = tsvRows(toNotesTsv([day({ notes: broken })], '2026-06'))[0];

		// タブと改行は落とし、引用符は TSV の作法どおり二重にする
		expect(line).toBe('"・GitHub fix: ""引用符"" と 改行"');
	});
});
