import { describe, expect, it } from 'bun:test';
import { maskEmail, redact, shorten } from './redact';

/**
 * 通知に資格情報が混ざるのは、通知が無いことより悪い。
 * 実際に保存・送信しうる形をそのまま並べて縛る。
 */
describe('redact', () => {
	const cases: [string, string, string][] = [
		[
			'Backlog は API キーを URL のクエリに載せる',
			'https://example.backlog.com/api/v2/users/1/activities?apiKey=abc123XYZ&count=100',
			'abc123XYZ'
		],
		['Authorization: Bearer', 'failed with Authorization: Bearer ghs_secretvalue123', 'ghs_secretvalue123'],
		['Authorization: Basic', 'Authorization: Basic bWU6dG9rZW4=', 'bWU6dG9rZW4='],
		['Slack のユーザートークン', 'invalid token xoxp-123-456-abcdef', 'xoxp-123-456-abcdef'],
		['GitHub の PAT', 'bad credentials ghp_AAAABBBBCCCC1111', 'ghp_AAAABBBBCCCC1111'],
		['GitLab の PAT', 'PRIVATE-TOKEN glpat-xY_z-123456', 'glpat-xY_z-123456'],
		['Stripe の本番キー', 'no such customer sk_live_51ABCdefGHI', 'sk_live_51ABCdefGHI'],
		['Stripe の webhook secret', 'signature whsec_ABCdef123456', 'whsec_ABCdef123456'],
		['Atlassian の API トークン', 'unauthorized ATATT3xFfGF0abc.def-ghi', 'ATATT3xFfGF0abc.def-ghi']
	];

	for (const [name, input, secret] of cases) {
		it(`${name} を伏せる`, () => {
			const out = redact(input);
			expect(out).not.toContain(secret);
			expect(out).toContain('***');
		});
	}

	it('GitHub App の秘密鍵は丸ごと落とす', () => {
		const pem =
			'-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA1234\nabcd\n-----END RSA PRIVATE KEY-----';
		const out = redact(`error while signing\n${pem}`);
		expect(out).not.toContain('MIIEowIBAAKCAQEA1234');
		expect(out).toContain('***');
	});

	it('秘密が無ければ何も変えない', () => {
		const msg = 'Jira API がエラーを返しました (HTTP 500): internal error';
		expect(redact(msg)).toBe(msg);
	});

	it('長い本文は切る', () => {
		expect(shorten('あ'.repeat(1000)).length).toBe(901); // 900 + 省略記号
		expect(shorten('短い')).toBe('短い');
	});
});

describe('maskEmail', () => {
	it('ローカル部を伏せ、ドメインは残す', () => {
		expect(maskEmail('taro.yamada@example.com')).toBe('ta***@example.com');
	});

	it('1文字のローカル部でも全部は出さない', () => {
		expect(maskEmail('a@example.com')).toBe('a***@example.com');
	});

	it('未設定は「なし」', () => {
		expect(maskEmail(null)).toBe('(なし)');
		expect(maskEmail(undefined)).toBe('(なし)');
		expect(maskEmail('')).toBe('(なし)');
	});

	it('メールに見えない文字列はまるごと伏せる', () => {
		expect(maskEmail('not-an-email')).toBe('***');
	});
});
