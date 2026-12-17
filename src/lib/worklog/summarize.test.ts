import { describe, expect, it } from 'bun:test';
import {
	summarize,
	SOURCE_BUFFER,
	type ActivityEvent,
	type DaySummary,
	type SummarizeOptions
} from './summarize';
import type { SourceKind } from './entitlement';

/**
 * E2E（e2e/flow.test.ts）が実データで「開始 9:23 / 終了 13:38 / 休憩 1:45 / 実働 2:30」まで
 * 検証しているので、ここには E2E から作れない境界だけを残している。
 */

/** JST の日時から epoch 秒。JST = UTC+9 */
const jst = (y: number, m: number, d: number, h = 0, min = 0, s = 0) =>
	Date.UTC(y, m - 1, d, h - 9, min, s) / 1000;

/** 既定は Slack（前後対称）。ソース別のバッファを見たいときだけ kind を渡す。 */
const ev = (ts: number, kind: SourceKind = 'slack'): ActivityEvent => ({ ts, kind });

const opts = (over: Partial<SummarizeOptions> = {}): SummarizeOptions => ({
	tz: 'Asia/Tokyo',
	month: '2026-06',
	breakMinutes: 45,
	perMsgMinutes: 15,
	...over
});

const toMin = (hm: string) => {
	const [h, m] = hm.split(':').map(Number);
	return h * 60 + m;
};

/**
 * スプレッドシートは貼り付けた「開始 / 終了 / 休憩」から 実働 = 終了 - 開始 - 休憩 を再計算する。
 * 表示値と workMin がずれると請求額がずれるので、境界ケースでは必ず確認する。
 */
const expectSpreadsheetConsistency = (s: DaySummary) => {
	expect(s.workMin + s.breakMin).toBe(toMin(s.end) - toMin(s.start));
};

describe('セッション分割の境界', () => {
	it('閾値ちょうどの間隔で区切り、1秒足りなければ繋げる', () => {
		const base = jst(2026, 6, 1, 10, 0);

		// Slack は前後 3.75 分ずつなので、閾値45分に達するのは生の間隔 52.5 分から
		expect(summarize([ev(base), ev(base + 3150)], opts())[0].sessions).toBe(2);
		expect(summarize([ev(base), ev(base + 3150 - 1)], opts())[0].sessions).toBe(1);
	});

	it('活動が無ければ空を返す（500 にしない）', () => {
		expect(summarize([], opts())).toEqual([]);
	});
});

describe('稼働日の境界（既定 5:00）', () => {
	it('深夜まで働いた日は翌日に割れず、24時以降の表記で続く', () => {
		// 23:58 の活動 + 前後30分(Slack は 0.25 倍なので 120 分設定で 30 分)。暦日で切ると
		// 23:59 で頭打ちになり、続きが翌日の行になってしまう。稼働日なら同じ行のまま 24:28 まで伸びる。
		const [s] = summarize([ev(jst(2026, 6, 1, 23, 58))], opts({ perMsgMinutes: 120 }));

		expect(s.date).toBe('2026-06-01');
		expect(s.start).toBe('23:28');
		expect(s.end).toBe('24:28');
		expectSpreadsheetConsistency(s);
	});

	it('5:00 より前の活動は前日の稼働に入る', () => {
		// 実データで出た「0:58 開始・休憩14:05（1:13〜7:46）」を潰すための挙動。
		// 14時間の休憩は睡眠であって休憩ではない。
		const [s] = summarize(
			[ev(jst(2026, 6, 1, 22, 0)), ev(jst(2026, 6, 2, 1, 0))],
			opts({ breakMinutes: 45 })
		);

		expect(summarize([ev(jst(2026, 6, 2, 1, 0))], opts())[0].date).toBe('2026-06-01');
		// 22:00 と 25:00 が1日にまとまり、あいだが休憩になる
		expect(s.date).toBe('2026-06-01');
		expect(s.start).toBe('21:56');
		expect(s.end).toBe('25:04');
		expect(s.breaks).toEqual([{ from: '22:04', to: '24:56' }]);
		expectSpreadsheetConsistency(s);
	});

	it('5:00 以降なら当日として扱う', () => {
		expect(summarize([ev(jst(2026, 6, 2, 5, 0))], opts())[0].date).toBe('2026-06-02');
		expect(summarize([ev(jst(2026, 6, 2, 4, 59))], opts())[0].date).toBe('2026-06-01');
	});

	it('境界は変更できる（0:00 にすれば従来どおり暦日で切れる）', () => {
		const e = [ev(jst(2026, 6, 2, 1, 0))];
		expect(summarize(e, opts({ dayStartMinutes: 0 }))[0].date).toBe('2026-06-02');
		expect(summarize(e, opts({ dayStartMinutes: 4 * 60 }))[0].date).toBe('2026-06-01');
	});

	it('稼働日の枠(24時間)を超えては伸びない', () => {
		// 4:50 の活動 + 後ろバッファ60分。翌日の 5:00 を越えないこと。
		const [s] = summarize([ev(jst(2026, 6, 2, 4, 50))], opts({ perMsgMinutes: 240 }));

		expect(s.date).toBe('2026-06-01');
		expect(s.end).toBe('28:59'); // 翌 4:59 = 28:59
		expectSpreadsheetConsistency(s);
	});
});

describe('タイムゾーン', () => {
	it('同じ瞬間が tz によって別の月に属する', () => {
		// 2026-05-31 23:00 UTC = 2026-06-01 08:00 JST
		const ts = Date.UTC(2026, 4, 31, 23, 0) / 1000;

		expect(summarize([ev(ts)], opts({ tz: 'Asia/Tokyo' }))[0].date).toBe('2026-06-01');
		expect(summarize([ev(ts)], opts({ tz: 'UTC' }))).toHaveLength(0);
	});
});

describe('表示値の整合', () => {
	it('休憩を複数挟んでも 終了-開始-休憩 = 実働 が崩れない', () => {
		const [s] = summarize(
			[
				// 午前(9:30-11:00) / 昼休み / 午後(13:00-13:30) / 中断 / 夕方(15:00-15:20)
				ev(jst(2026, 6, 5, 9, 30)),
				ev(jst(2026, 6, 5, 10, 15)),
				ev(jst(2026, 6, 5, 11, 0)),
				ev(jst(2026, 6, 5, 13, 0)),
				ev(jst(2026, 6, 5, 13, 30)),
				ev(jst(2026, 6, 5, 15, 0)),
				ev(jst(2026, 6, 5, 15, 20))
			],
			opts()
		);

		expect(s.sessions).toBe(3);
		expect(s.breaks).toHaveLength(2);
		expectSpreadsheetConsistency(s);
	});
});

describe('ソース別のバッファ', () => {
	it('コミット1件は手前に長く取る（Slack の1投稿より実働が長い）', () => {
		const at = jst(2026, 6, 3, 15, 0);

		const [slack] = summarize([ev(at, 'slack')], opts());
		const [github] = summarize([ev(at, 'github')], opts());

		// Slack: 前後 3.75 分 = 7.5分 / GitHub: 手前 45分 + 後ろ 3.75分 = 48.75分
		expect(slack.workMin).toBe(8);
		expect(github.workMin).toBe(49);

		// コミットは作業の「終わり」なので、開始が手前へ大きく伸びる
		expect(slack.start).toBe('14:56');
		expect(github.start).toBe('14:15');
		expect(github.end).toBe('15:04');

		expectSpreadsheetConsistency(slack);
		expectSpreadsheetConsistency(github);
	});

	it('セッションの先頭と末尾のソースでバッファが決まる', () => {
		// 15:00 コミット → 15:30 Slack。手前は GitHub、後ろは Slack のバッファ。
		const [s] = summarize(
			[ev(jst(2026, 6, 3, 15, 0), 'github'), ev(jst(2026, 6, 3, 15, 30), 'slack')],
			opts()
		);

		expect(s.sessions).toBe(1);
		expect(s.start).toBe('14:15'); // 15:00 - 45分
		expect(s.end).toBe('15:34'); // 15:30 + 3.75分
		expectSpreadsheetConsistency(s);
	});

	it('バッファが長いソースほど休憩に切れにくい', () => {
		// 60分の間隔。Slack 同士なら 60-7.5=52.5 で切れるが、
		// あいだに GitHub が挟まると手前バッファ45分ぶん埋まって繋がる。
		const a = jst(2026, 6, 3, 10, 0);
		expect(summarize([ev(a), ev(a + 60 * 60)], opts())[0].sessions).toBe(2);
		expect(summarize([ev(a), ev(a + 60 * 60, 'github')], opts())[0].sessions).toBe(1);
	});

	it('全ソースにバッファが定義されている（未定義だと NaN になる）', () => {
		for (const [kind, b] of Object.entries(SOURCE_BUFFER)) {
			expect(b.before).toBeGreaterThan(0);
			expect(b.after).toBeGreaterThan(0);
			expect(summarize([ev(jst(2026, 6, 3, 12, 0), kind as SourceKind)], opts())[0].workMin)
				.toBeGreaterThan(0);
		}
	});
});

describe('作業の材料の上限', () => {
	// 10 個の別々の案件に 1 件ずつ
	const many = Array.from({ length: 10 }, (_, i) => ({
		ts: jst(2026, 6, 1, 9 + i, 0),
		kind: 'github' as const,
		group: `repo-${i}`
	}));

	it('既定は MAX_NOTES_PER_DAY で切り、切った数を残す', () => {
		const [day] = summarize(many, opts());
		expect(day.notes).toHaveLength(8);
		expect(day.notesOmitted).toBe(2);
	});

	it('maxNotes を渡せば全部並ぶ（日報は全部あるほうが書きやすい）', () => {
		const [day] = summarize(many, opts({ maxNotes: Infinity }));
		expect(day.notes).toHaveLength(10);
		expect(day.notesOmitted).toBe(0);
	});
});
