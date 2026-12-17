import { describe, expect, it } from 'bun:test';
import { groupKey, isNoise, MAX_MESSAGE, MAX_STACK, sanitizeReport } from './client-error';

/** sanitizeReport は unknown を受ける入口なので、不正な値も渡せる形にしておく。 */
const base = (over: Record<string, unknown> = {}) => ({
	message: 'TypeError: x is not a function',
	path: '/connect',
	kind: 'render',
	...over
});

describe('sanitizeReport', () => {
	it('必要な項目が揃っていれば受ける', () => {
		const r = sanitizeReport(base({ stack: 'at foo', ua: 'Mozilla/5.0' }));
		expect(r).toEqual({
			message: 'TypeError: x is not a function',
			path: '/connect',
			kind: 'render',
			stack: 'at foo',
			ua: 'Mozilla/5.0'
		});
	});

	it('オブジェクトでない・文言が空・種別が不明なものは受けない', () => {
		expect(sanitizeReport(null)).toBeNull();
		expect(sanitizeReport('boom')).toBeNull();
		expect(sanitizeReport(base({ message: '   ' }))).toBeNull();
		expect(sanitizeReport(base({ kind: 'whatever' }))).toBeNull();
	});

	it('パスはクエリとフラグメントを捨てる（?apiKey= のような値を運ばない）', () => {
		expect(sanitizeReport(base({ path: '/connect?apiKey=secret' }))?.path).toBe('/connect');
		expect(sanitizeReport(base({ path: '/nippou#x' }))?.path).toBe('/nippou');
	});

	it('自サイトの絶対パス以外は / に倒す', () => {
		expect(sanitizeReport(base({ path: 'https://evil.example/x' }))?.path).toBe('/');
		expect(sanitizeReport(base({ path: '' }))?.path).toBe('/');
	});

	it('長すぎる文言とスタックは切る', () => {
		const r = sanitizeReport(base({ message: 'a'.repeat(5000), stack: 'b'.repeat(9000) }));
		expect(r?.message.length).toBe(MAX_MESSAGE);
		expect(r?.stack?.length).toBe(MAX_STACK);
	});
});

describe('isNoise', () => {
	it('中身の無い cross-origin のエラーを落とす', () => {
		expect(isNoise({ message: 'Script error.' })).toBe(true);
	});

	it('ResizeObserver のループ通知を落とす', () => {
		expect(isNoise({ message: 'ResizeObserver loop completed with undelivered notifications.' })).toBe(true);
	});

	it('遷移で切れた読み込みを落とす', () => {
		expect(isNoise({ message: 'Failed to fetch' })).toBe(true);
		expect(isNoise({ message: 'AbortError: The user aborted a request.' })).toBe(true);
	});

	it('拡張機能から出たものを落とす', () => {
		expect(
			isNoise({ message: 'TypeError: undefined', stack: 'at chrome-extension://abc/x.js:1:1' })
		).toBe(true);
	});

	it('クローラで起きたものを落とす（AdsBot は動的 import を通さない）', () => {
		const ua =
			'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.8010.36 Mobile Safari/537.36 (compatible; AdsBot-Google-Mobile; +http://www.google.com/mobile/adsbot.html)';
		expect(
			isNoise({ message: 'TypeError: Failed to fetch dynamically imported module: https://worklog.example.com/_app/immutable/nodes/4.x.js', ua })
		).toBe(true);
		expect(isNoise({ message: 'TypeError: x', ua: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' })).toBe(true);
	});

	it('同じ文言でも人のブラウザなら残す', () => {
		expect(
			isNoise({
				message: 'TypeError: Failed to fetch dynamically imported module: https://worklog.example.com/_app/immutable/nodes/4.x.js',
				ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.6.1 Mobile/15E148 Safari/604.1'
			})
		).toBe(false);
	});

	it('自分のコードのエラーは残す', () => {
		expect(isNoise({ message: 'TypeError: x is not a function', stack: 'at /_app/x.js' })).toBe(false);
	});
});

describe('groupKey', () => {
	it('スタックを含めない（ビルドごとにファイル名が変わるため）', () => {
		const a = sanitizeReport(base({ stack: 'at /_app/immutable/aaa.js' }))!;
		const b = sanitizeReport(base({ stack: 'at /_app/immutable/bbb.js' }))!;
		expect(groupKey(a)).toBe(groupKey(b));
	});

	it('画面が違えば別のまとまりになる', () => {
		const a = sanitizeReport(base({ path: '/connect' }))!;
		const b = sanitizeReport(base({ path: '/nippou' }))!;
		expect(groupKey(a)).not.toBe(groupKey(b));
	});
});
