import { afterEach, describe, expect, it } from 'bun:test';
import { fetchWithRetry, SourceError } from './http';

/**
 * 接続失敗の再試行。
 *
 * 本番で「Unable to connect」が1回出ただけで、その月の OpenProject が丸ごと0件になった。
 * あとから同じ URL を叩くと普通に応答したので、名前解決か経路の一時的な失敗だった。
 * 月1回の集計で、瞬間的な失敗がそのまま稼働の欠落になるのは割に合わない。
 */

const realFetch = globalThis.fetch;
afterEach(() => {
	globalThis.fetch = realFetch;
});

const stubFetch = (impl: () => Promise<Response>) => {
	let calls = 0;
	globalThis.fetch = (() => {
		calls++;
		return impl();
	}) as unknown as typeof fetch;
	return () => calls;
};

describe('fetchWithRetry', () => {
	it('一度きりの接続失敗なら、やり直して成功を返す', async () => {
		let first = true;
		const calls = stubFetch(async () => {
			if (first) {
				first = false;
				throw new Error('Unable to connect. Is the computer able to access the url?');
			}
			return new Response('ok');
		});

		const res = await fetchWithRetry('https://example.test/', {}, { source: 'openproject' });
		expect(res.status).toBe(200);
		expect(calls()).toBe(2);
	});

	it('接続失敗が続けば、元の例外をそのまま投げる', async () => {
		const calls = stubFetch(async () => {
			throw new Error('Unable to connect');
		});

		expect(fetchWithRetry('https://example.test/', {}, { source: 'openproject' })).rejects.toThrow(
			'Unable to connect'
		);
		// 3回で諦める（無限に粘らない）
		await Bun.sleep(2000);
		expect(calls()).toBe(3);
	});

	it('レート制限は待って再試行し、回復したら返す', async () => {
		let n = 0;
		stubFetch(async () => {
			n++;
			return n === 1
				? new Response('slow down', { status: 429, headers: { 'retry-after': '1' } })
				: new Response('ok');
		});

		const res = await fetchWithRetry('https://example.test/', {}, { source: 'slack' });
		expect(res.status).toBe(200);
		expect(n).toBe(2);
	}, 15_000);

	it('レート制限が続けば SourceError にする', async () => {
		stubFetch(async () => new Response('', { status: 429, headers: { 'retry-after': '1' } }));

		expect(
			fetchWithRetry('https://example.test/', {}, { source: 'slack', attempts: 2 })
		).rejects.toBeInstanceOf(SourceError);
	}, 15_000);

	it('接続失敗でレート制限の試行回数を使い切らない', async () => {
		// 1回落ちてから 429 が2回続く。attempts=2 を接続失敗で消費していたら
		// 429 の再試行が行われずに終わってしまう
		let n = 0;
		const calls = stubFetch(async () => {
			n++;
			if (n === 1) throw new Error('Unable to connect');
			if (n === 2) return new Response('', { status: 429, headers: { 'retry-after': '1' } });
			return new Response('ok');
		});

		const res = await fetchWithRetry('https://example.test/', {}, { source: 'slack', attempts: 2 });
		expect(res.status).toBe(200);
		expect(calls()).toBe(3);
	}, 15_000);
});
