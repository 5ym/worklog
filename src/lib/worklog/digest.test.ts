import { describe, expect, it } from 'bun:test';
import { makeFormatter } from './dates';
import {
	diagnose,
	dueDay,
	formatActivity,
	formatDigest,
	reachedExit,
	sameSnapshot,
	type FunnelSnapshot
} from './digest';

const jst = makeFormatter('Asia/Tokyo');
const snap = (o: Partial<FunnelSnapshot> = {}): FunnelSnapshot => ({
	users: 0,
	connected: 0,
	generated: 0,
	withEvents: 0,
	runs: 0,
	...o
});

// 2026-07-31 09:00 JST = 2026-07-31 00:00 UTC
const JST_0900 = Date.UTC(2026, 6, 31, 0, 0, 0) / 1000;

describe('dueDay', () => {
	it('指定時刻より前は送らない', () => {
		expect(dueDay(JST_0900 - 60, jst)).toBeNull();
	});

	it('指定時刻ちょうどで送る', () => {
		expect(dueDay(JST_0900, jst)).toBe('2026-07-31');
	});

	it('時刻を過ぎたあとも同じ日を返す（落ちていて跨いでも次に起きたときに送れる）', () => {
		expect(dueDay(JST_0900 + 8 * 3600, jst)).toBe('2026-07-31');
	});

	it('日付が変わると別の日になる（前日ぶんは送られない）', () => {
		expect(dueDay(JST_0900 + 24 * 3600, jst)).toBe('2026-08-01');
	});

	it('日を跨いだ直後は、その日の時刻が来るまで待つ', () => {
		// 2026-08-01 00:30 JST
		expect(dueDay(JST_0900 + 15.5 * 3600, jst)).toBeNull();
	});
});

describe('diagnose', () => {
	it('登録が0なら出し先の問題だと言う', () => {
		expect(diagnose(snap())).toContain('出し先の問題');
	});

	it('登録はあるが連携が0なら連携の手順を疑う', () => {
		expect(diagnose(snap({ users: 5 }))).toContain('連携の手順が重い');
	});

	it('生成したのに活動が0の人がいるのを最優先にする', () => {
		const d = diagnose(snap({ users: 5, connected: 4, generated: 4, withEvents: 1, runs: 6 }));
		expect(d).toContain('最優先');
		expect(d).toContain('3 人');
	});

	it('活動0の人がいるなら、生成まで届いていない人より優先する', () => {
		// connected(5) > generated(3) も同時に成立するが、重いほうを返す
		const d = diagnose(snap({ users: 6, connected: 5, generated: 3, withEvents: 0, runs: 3 }));
		expect(d).toContain('最優先');
	});

	it('連携したのに生成まで届いていない', () => {
		const d = diagnose(snap({ users: 6, connected: 5, generated: 3, withEvents: 3, runs: 3 }));
		expect(d).toContain('生成まで届いていない');
	});

	it('全員1枚出せていたら本人に聞けと言う', () => {
		const d = diagnose(snap({ users: 3, connected: 3, generated: 3, withEvents: 3, runs: 5 }));
		expect(d).toContain('本人に精度を聞く');
	});
});

describe('formatDigest', () => {
	it('前回からの増分を添える', () => {
		const out = formatDigest(
			snap({ users: 5, connected: 3, generated: 1, withEvents: 1, runs: 2 }),
			snap({ users: 2, connected: 3, generated: 0, withEvents: 0, runs: 0 })
		);
		expect(out).toContain('(+3)');
		expect(out).toContain('(+1)');
		// 変わっていない行に増分は付けない
		expect(out.split('\n')[1]).not.toContain('+');
	});

	it('前回が無ければ増分を出さない', () => {
		expect(formatDigest(snap({ users: 5 }), null)).not.toContain('+');
	});
});

describe('reachedExit', () => {
	it('30人に届いた回だけ true', () => {
		expect(reachedExit(snap({ generated: 30 }), snap({ generated: 29 }))).toBe(true);
	});

	it('すでに超えていたら二度目は通知しない', () => {
		expect(reachedExit(snap({ generated: 31 }), snap({ generated: 30 }))).toBe(false);
	});

	it('届いていなければ false', () => {
		expect(reachedExit(snap({ generated: 29 }), snap({ generated: 20 }))).toBe(false);
	});
});

describe('sameSnapshot', () => {
	it('全部同じなら true', () => {
		expect(sameSnapshot(snap({ users: 3, runs: 1 }), snap({ users: 3, runs: 1 }))).toBe(true);
	});

	it('生成の回数だけ増えていても差とみなす（同じ人の再計算も動きのうち）', () => {
		expect(sameSnapshot(snap({ users: 3, runs: 2 }), snap({ users: 3, runs: 1 }))).toBe(false);
	});

	it('前回が無ければ差とみなす', () => {
		expect(sameSnapshot(snap(), null)).toBe(false);
	});
});

describe('formatActivity', () => {
	it('段別に人数とソース内訳を出す', () => {
		const text = formatActivity([
			{ event: 'connect_view', users: 2, details: [] },
			{
				event: 'connect_attempt',
				users: 2,
				details: [
					{ detail: 'slack', users: 1 },
					{ detail: 'github', users: 1 }
				]
			},
			{ event: 'connect_error', users: 1, details: [{ detail: 'slack', users: 1 }] }
		]);

		expect(text).toContain('昨日の動き:');
		expect(text).toContain('連携画面を見た');
		expect(text).toContain('2人');
		expect(text).toContain('（slack 1 / github 1）');
		expect(text).toContain('連携に失敗した');
	});

	it('動きが無ければ空文字（ダイジェストに空の段を足さない）', () => {
		expect(formatActivity([])).toBe('');
	});

	it('知らないイベントだけなら出さない（ラベルの無い行を作らない）', () => {
		expect(formatActivity([{ event: 'unknown_event', users: 1, details: [] }])).toBe('');
	});
});
