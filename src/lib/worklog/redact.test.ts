import { describe, expect, it } from 'bun:test';
import { maskEmail, redact, shorten } from './redact';

/**
 * 通知に資格情報が混ざるのは、通知が無いことより悪い。
 * 実際に保存・送信しうる形をそのまま並べて縛る。
 *
 * 作り物の値も、本物の形のまま書くと secret scanning が拾う。接頭辞と本体を分けて組み立てる。
 */
describe('redact', () => {
	/** [名前, 秘密の値, 通知に混ざるときの文脈] */
	const cases: [string, string, (secret: string) => string][] = [
		[
			'Backlog は API キーを URL のクエリに載せる',
			'abc123' + 'XYZ',
			(x) => `https://example.backlog.com/api/v2/users/1/activities?apiKey=${x}&count=100`
		],
		['Authorization: Bearer', 'ghs_' + 'secretvalue123', (x) => `failed with Authorization: Bearer ${x}`],
		['Authorization: Basic', 'bWU6' + 'dG9rZW4=', (x) => `Authorization: Basic ${x}`],
		['Slack のユーザートークン', 'xoxp-' + '123-456-abcdef', (x) => `invalid token ${x}`],
		['GitHub の PAT', 'ghp_' + 'AAAABBBBCCCC1111', (x) => `bad credentials ${x}`],
		['GitLab の PAT', 'glpat-' + 'xY_z-123456', (x) => `PRIVATE-TOKEN ${x}`],
		['Stripe の本番キー', 'sk_' + 'live_' + '51ABCdefGHI', (x) => `no such customer ${x}`],
		['Stripe の webhook secret', 'whsec_' + 'ABCdef123456', (x) => `signature ${x}`],
		['Atlassian の API トークン', 'ATATT' + '3xFfGF0abc.def-ghi', (x) => `unauthorized ${x}`]
	];

	for (const [name, secret, context] of cases) {
		it(`${name} を伏せる`, () => {
			const out = redact(context(secret));
			expect(out).not.toContain(secret);
			expect(out).toContain('***');
		});
	}

	it('GitHub App の秘密鍵は丸ごと落とす', () => {
		const body = 'MIIE' + 'owIBAAKCAQEA1234';
		const pem = ['BEGIN', 'END'].map((w) => `-----${w} RSA ${'PRIVATE'} KEY-----`);
		const out = redact(`error while signing\n${pem[0]}\n${body}\nabcd\n${pem[1]}`);
		expect(out).not.toContain(body);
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
