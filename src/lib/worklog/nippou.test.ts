import { describe, expect, it } from 'bun:test';
import { formatNippou, weekdayLabel } from './nippou';
import type { DaySummary } from './summarize';

const day = (over: Partial<DaySummary> = {}): DaySummary => ({
	date: '2026-06-17',
	start: '9:12',
	end: '23:58',
	breaks: [{ from: '12:08', to: '13:08' }],
	breakMin: 60,
	workMin: 800,
	count: 12,
	sessions: 2,
	notes: [],
	notesOmitted: 0,
	...over
});

describe('weekdayLabel', () => {
	it('暦日の曜日を返す（時差で前日にずれない）', () => {
		expect(weekdayLabel('2026-06-17')).toBe('水');
		expect(weekdayLabel('2026-06-21')).toBe('日');
	});
});

describe('formatNippou', () => {
	it('稼働の行と、やったことの箇条書きを並べる', () => {
		const text = formatNippou(
			day({
				notes: [
					{ kind: 'github', name: 'billing-api: 締め処理のリトライを追加', count: 3 },
					{ kind: 'slack', name: '#proj-billing', count: 7 }
				]
			})
		);
		expect(text).toStartWith('2026-06-17（水）\n');
		expect(text).toContain('■ 稼働\n9:12〜23:58（休憩 1:00、実働 13:20）');
		expect(text).toContain('■ やったこと\n・GitHub billing-api: 締め処理のリトライを追加\n・Slack #proj-billing\n');
	});

	it('件数は出さない。読むのは提出先の人で、投稿数は雑音になる', () => {
		const text = formatNippou(day({ notes: [{ kind: 'slack', name: '#general', count: 20 }] }));
		expect(text).toContain('・Slack #general\n');
		expect(text).not.toContain('20件');
		expect(text).not.toContain('(20)');
	});

	it('材料が無い日も「やったこと」の空の箇条書きを残す', () => {
		expect(formatNippou(day())).toContain('■ やったこと\n・\n');
	});

	it('明日やることと所感は空欄のまま。本人が書くところ', () => {
		const text = formatNippou(day());
		expect(text).toContain('■ 明日やること\n・\n\n■ 所感\n・\n');
	});

	it('上限で切った分は「ほかn件」として残す', () => {
		const text = formatNippou(
			day({ notes: [{ kind: 'jira', name: 'PROJ-1', count: 1 }], notesOmitted: 3 })
		);
		expect(text).toContain('・Jira PROJ-1\n・ほか3件\n');
	});
});
