import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { Client, githubAppEnv, startApp, startSlackStub, text, type App } from './helpers';
import { addMonths, previousMonth } from '../src/lib/worklog/dates';

/**
 * 制限なし（ENFORCE_PLAN_LIMITS を指定しない＝既定）の検証。自分で動かすときの標準の設定。
 *
 * 確認したいのは2点:
 *   1. Free でも全期間・全ソースが使える
 *   2. それでも「本来ロックだった月」の記録は残る
 */

const E2E_SECRET = 'e2e-secret';
const targetMonth = previousMonth(new Date(), 'Asia/Tokyo');
const [year, month] = targetMonth.split('-').map(Number);
const at = (h: number, m: number) => Date.UTC(year, month - 1, 15, h - 9, m) / 1000;

let app: App;
let stub: ReturnType<typeof startSlackStub>;
let c: Client;

beforeAll(async () => {
	stub = startSlackStub([at(9, 30), at(10, 15), at(11, 0)]);
	app = await startApp({
		SLACK_API_BASE: stub.url,
		E2E_LOGIN_SECRET: E2E_SECRET,
		...githubAppEnv()
	});
	c = new Client(app.origin);
	await c.post('/auth/e2e', { secret: E2E_SECRET, email: 'early@example.com' });
	await c.post('/connect?/slack', { token: 'xoxp-e2e-token' });
}, 120_000);

afterAll(() => {
	app?.close();
	stub?.close();
});

it('適用していない制限を画面が告知しない', async () => {
	for (const path of ['/', '/connect', '/account']) {
		const html = (await c.get(path)).html;
		const page = text(html);
		expect(page).not.toContain('Free の対象は');
		expect(page).not.toContain('Free で作れるのは');
		expect(page).not.toContain('早期利用期間');
		// プランの札（Free / Pro）も出さない
		expect(html).not.toMatch(/>\s*(Free|Pro)\s*</);
	}
});

it('Free でも Free の範囲外の月を作れる', async () => {
	const old = addMonths(targetMonth, -8);
	const res = await c.get(`/reports/${old}`);

	expect(res.status).toBe(200);
	expect(text(res.html)).toContain(`${old} の稼働表`);
	expect(text(res.html)).not.toContain('Pro の対象です');
}, 30_000);

it('本来ロックだった月を enforced=0 で記録する', () => {
	const db = new Database(app.dbPath, { readonly: true });
	const hits = db.query('SELECT requested_month, enforced FROM paywall_hits').all() as {
		requested_month: string;
		enforced: number;
	}[];
	db.close();

	expect(hits).toContainEqual({ requested_month: addMonths(targetMonth, -8), enforced: 0 });
});

it('Free の範囲内の月は記録しない', async () => {
	await c.get(`/reports/${targetMonth}`);

	const db = new Database(app.dbPath, { readonly: true });
	const months = db
		.query('SELECT requested_month FROM paywall_hits')
		.all()
		.map((r) => (r as { requested_month: string }).requested_month);
	db.close();

	expect(months).not.toContain(targetMonth);
}, 30_000);

it('Free でも2つ目以降の連携を追加できる', async () => {
	const res = await c.post('/connect?/gitlab', { url: 'https://gitlab.example', token: 'glpat_e2e' });

	// GitLab API はスタブしていないので接続自体は失敗するが、
	// 連携数の上限で拒否されていないこと（＝制限が外れていること）を確認する
	// （このユーザーは beforeAll で Slack を1つ繋いでいるので、これは2つ目にあたる）
	expect(text(res.html)).not.toContain('繋げる連携は1つまで');

	const connect = text((await c.get('/connect')).html);
	expect(connect).toContain('GitHub App をインストールする'); // 接続導線が出ている
	expect(connect).not.toContain('繋げる連携は1つまで');
});
