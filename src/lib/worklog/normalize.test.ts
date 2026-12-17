import { describe, expect, it } from 'bun:test';
import { normalizeBacklogSpace, normalizeBaseUrl, normalizePlaneInput, splitList } from './normalize';

describe('normalizeBacklogSpace', () => {
	it('スペース名だけなら .backlog.com を補う', () => {
		expect(normalizeBacklogSpace('example')).toBe('example.backlog.com');
	});

	it('ホスト名が入っていればそのまま使う', () => {
		expect(normalizeBacklogSpace('example.backlog.com')).toBe('example.backlog.com');
		expect(normalizeBacklogSpace('example.backlog.jp')).toBe('example.backlog.jp');
		expect(normalizeBacklogSpace('example.backlogtool.com')).toBe('example.backlogtool.com');
	});

	it('スキームと末尾スラッシュを落とす', () => {
		expect(normalizeBacklogSpace('https://example.backlog.com/')).toBe('example.backlog.com');
		expect(normalizeBacklogSpace('http://example.backlog.com')).toBe('example.backlog.com');
		expect(normalizeBacklogSpace('  example.backlog.com//  ')).toBe('example.backlog.com');
	});

	it('空入力は空を返す', () => {
		expect(normalizeBacklogSpace('')).toBe('');
		expect(normalizeBacklogSpace('   ')).toBe('');
	});
});

describe('normalizeBaseUrl', () => {
	it('スキームを省略したら https を補う', () => {
		expect(normalizeBaseUrl('example.openproject.com')).toBe('https://example.openproject.com');
	});

	it('明示されたスキームは変えない（http のまま保つ）', () => {
		expect(normalizeBaseUrl('http://op.internal:8080')).toBe('http://op.internal:8080');
		expect(normalizeBaseUrl('https://example.openproject.com')).toBe(
			'https://example.openproject.com'
		);
	});

	it('末尾スラッシュを落とす', () => {
		expect(normalizeBaseUrl('https://example.openproject.com///')).toBe(
			'https://example.openproject.com'
		);
	});

	it('空入力は空を返す', () => {
		expect(normalizeBaseUrl('')).toBe('');
		expect(normalizeBaseUrl('  ')).toBe('');
	});
});

describe('splitList', () => {
	it('カンマ区切りを分けて空要素を落とす', () => {
		expect(splitList('a@b.c, d@e.f')).toEqual(['a@b.c', 'd@e.f']);
		expect(splitList(' a , , b ,')).toEqual(['a', 'b']);
		expect(splitList('')).toEqual([]);
		expect(splitList(',,,')).toEqual([]);
	});
});

describe('normalizePlaneInput', () => {
	it('自ホストの URL と slug をそのまま使う', () => {
		expect(normalizePlaneInput('https://plane.example.com', 'my-team')).toEqual({
			baseUrl: 'https://plane.example.com',
			workspace: 'my-team'
		});
	});

	it('スキームを補い、末尾スラッシュと /api/v1 を落とす', () => {
		expect(normalizePlaneInput('plane.example.com/', 'my-team').baseUrl).toBe(
			'https://plane.example.com'
		);
		expect(normalizePlaneInput('https://plane.example.com/api/v1/', 'my-team')).toEqual({
			baseUrl: 'https://plane.example.com',
			workspace: 'my-team'
		});
	});

	it('画面の URL を貼られたら、slug が空のときだけパスの先頭から拾う', () => {
		expect(normalizePlaneInput('https://plane.example.com/My-Team/projects/abc/issues', '')).toEqual({
			baseUrl: 'https://plane.example.com',
			workspace: 'my-team'
		});
		// 入力された slug が優先
		expect(normalizePlaneInput('https://plane.example.com/other/projects', 'mine').workspace).toBe(
			'mine'
		);
		// 壊れたパーセントエンコードでも例外にしない
		expect(normalizePlaneInput('https://plane.example.com/%zz/projects', '').workspace).toBe('%zz');
		// 管理画面などのパスは slug ではない
		expect(normalizePlaneInput('https://plane.example.com/god-mode/', '').workspace).toBe('');
	});

	it('Plane Cloud は画面のホストを API のホストに付け替える', () => {
		expect(normalizePlaneInput('https://app.plane.so/my-team/', '')).toEqual({
			baseUrl: 'https://api.plane.so',
			workspace: 'my-team'
		});
	});

	it('http のままでも受け付ける（LAN 内の自ホスト）', () => {
		expect(normalizePlaneInput('http://192.168.1.10:8080', 'ws').baseUrl).toBe(
			'http://192.168.1.10:8080'
		);
	});

	it('空や壊れた入力は空を返す', () => {
		expect(normalizePlaneInput('', 'ws')).toEqual({ baseUrl: '', workspace: 'ws' });
		expect(normalizePlaneInput('https://exa mple.com', 'ws').baseUrl).toBe('');
	});
});
