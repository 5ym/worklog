import { describe, expect, it } from 'bun:test';
import { localPath } from './local-path';

describe('localPath', () => {
	it('サイト内の道はそのまま返す', () => {
		expect(localPath('/')).toBe('/');
		expect(localPath('/account?upgraded=1#plan')).toBe('/account?upgraded=1#plan');
		expect(localPath('/settings')).toBe('/settings');
	});

	it('外を指すものは undefined', () => {
		for (const next of [
			'//evil.example',
			'//evil.example/path',
			'/\\evil.example',
			'/\\\\evil.example',
			'https://evil.example',
			'javascript:alert(1)',
			'evil.example',
			'',
			null,
			undefined
		]) {
			expect(localPath(next)).toBeUndefined();
		}
	});

	it('タブや改行を挟んだ // も弾く', () => {
		// URL の解析はタブ・改行を捨てるので、そのあとで // になるものも外扱いになる
		expect(localPath('/\t/evil.example')).toBeUndefined();
		expect(localPath('/\n/evil.example')).toBeUndefined();
	});
});
