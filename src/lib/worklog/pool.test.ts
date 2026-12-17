import { describe, expect, it } from 'bun:test';
import { mapLimit } from './pool';

describe('mapLimit', () => {
	it('入力の順序を保って返す', async () => {
		const out = await mapLimit([1, 2, 3, 4, 5], 2, async (n) => {
			await Bun.sleep((6 - n) * 5);
			return n * 10;
		});
		expect(out).toEqual([10, 20, 30, 40, 50]);
	});

	it('同時に走る数が上限を超えない', async () => {
		let running = 0;
		let peak = 0;
		await mapLimit(Array.from({ length: 20 }, (_, i) => i), 4, async () => {
			peak = Math.max(peak, ++running);
			await Bun.sleep(5);
			running--;
		});
		expect(peak).toBe(4);
	});

	it('空配列では何も呼ばない', async () => {
		let calls = 0;
		expect(
			await mapLimit([], 4, async () => {
				calls++;
				return 1;
			})
		).toEqual([]);
		expect(calls).toBe(0);
	});

	it('件数が上限より少なくても動く', async () => {
		expect(await mapLimit([1, 2], 8, async (n) => n + 1)).toEqual([2, 3]);
	});

	it('遅い1件が後続を止めない（区切りごとに待たない）', async () => {
		// 1件目だけ遅い。バッチ分割だと最初の区切りで全員が待たされる
		const started: number[] = [];
		const t0 = Date.now();
		await mapLimit([80, 5, 5, 5, 5, 5], 2, async (ms, i) => {
			started[i] = Date.now() - t0;
			await Bun.sleep(ms);
		});
		// 2番目のワーカーが遅い1件を待たずに最後まで進む
		expect(started[5]).toBeLessThan(80);
	});
});
