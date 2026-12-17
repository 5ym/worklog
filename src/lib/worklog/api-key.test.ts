import { describe, expect, it } from 'bun:test';
import { bearerApiKey, hashApiKey, keyPrefix, looksLikeApiKey, newApiKey } from './api-key';

/**
 * API キーの形。E2E は「発行 → 使える → 無効化」の流れを見るので、
 * ここでは形とハッシュの性質だけを押さえる。
 */

describe('newApiKey', () => {
	it('wl_ + base64url 43文字で、毎回違う', () => {
		const keys = Array.from({ length: 50 }, () => newApiKey());
		for (const k of keys) expect(k).toMatch(/^wl_[A-Za-z0-9_-]{43}$/);
		expect(new Set(keys).size).toBe(keys.length);
	});
});

describe('hashApiKey', () => {
	it('決定的で、平文とは別物の hex 64文字', () => {
		const key = newApiKey();
		const h = hashApiKey(key);
		expect(h).toMatch(/^[0-9a-f]{64}$/);
		expect(h).toBe(hashApiKey(key));
		expect(h).not.toContain(key.slice(3, 20));
	});
});

describe('keyPrefix', () => {
	it('wl_ を含む先頭10文字', () => {
		expect(keyPrefix('wl_abcdefghijklmnop')).toBe('wl_abcdefg');
	});
});

describe('bearerApiKey', () => {
	const key = newApiKey();

	it('Bearer からキーを取り出す（大文字小文字と余白は許す）', () => {
		expect(bearerApiKey(`Bearer ${key}`)).toBe(key);
		expect(bearerApiKey(`bearer   ${key} `)).toBe(key);
	});

	it('形が違うものは null（Cookie の値やセッション ID を索引に流さない）', () => {
		expect(bearerApiKey(null)).toBeNull();
		expect(bearerApiKey('')).toBeNull();
		expect(bearerApiKey(key)).toBeNull(); // Bearer が無い
		expect(bearerApiKey('Bearer ')).toBeNull();
		expect(bearerApiKey('Bearer wl_short')).toBeNull();
		expect(bearerApiKey('Basic dXNlcjpwYXNz')).toBeNull();
		expect(bearerApiKey(`Bearer ${'a'.repeat(46)}`)).toBeNull(); // 長さは合うが接頭辞が違う
		expect(looksLikeApiKey(key)).toBe(true);
	});
});
