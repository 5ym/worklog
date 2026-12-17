import { describe, expect, it } from 'bun:test';
import { sampleSummaries } from './sample';

/**
 * サンプルは「繋ぐ前に見せる成果物」なので、実物と形が違ってはいけない。
 * 本番と同じ summarize を通していること自体は型で担保されるが、
 * 出てくる数字が稼働表として不自然でないことはここで見る。
 */
describe('サンプルの稼働表', () => {
	const days = sampleSummaries();

	it('3日ぶんが出る', () => {
		expect(days.map((d) => d.date)).toEqual(['2026-06-01', '2026-06-02', '2026-06-03']);
	});

	it('実働が現実的な範囲に収まる', () => {
		// まばらなイベントにすると「実働1時間・休憩10時間」のような行が出る。
		// サンプルでそれを見せると嘘になるので、密度を保てているかを固定する。
		for (const d of days) {
			expect(d.workMin).toBeGreaterThanOrEqual(7 * 60);
			expect(d.workMin).toBeLessThanOrEqual(13 * 60);
			expect(d.breakMin).toBeLessThanOrEqual(3 * 60);
		}
	});

	it('日をまたぐ日が 24 時以降の表記で1行に収まる', () => {
		const last = days[2];
		expect(last.end).toBe('24:24');
		expect(Number(last.end.split(':')[0])).toBeGreaterThan(23);
	});

	it('作業の材料が案件ごとに出る', () => {
		expect(days[0].notes.map((n) => n.name)).toEqual(['#dev-team', 'billing-api']);
		// 本文ではなく見出しだけ
		expect(days[1].notes.map((n) => n.name)).toContain('明細の丸め誤差');
	});

	it('表示値の整合が崩れない（終了 - 開始 = 実働 + 休憩）', () => {
		const toMin = (hm: string) => {
			const [h, m] = hm.split(':').map(Number);
			return h * 60 + m;
		};
		for (const d of days) {
			expect(d.workMin + d.breakMin).toBe(toMin(d.end) - toMin(d.start));
		}
	});
});
