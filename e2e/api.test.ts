import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { Client, githubAppEnv, startApp, startSlackStub, text, type App } from './helpers';
import { addMonths, currentMonth, previousMonth } from '../src/lib/worklog/dates';

/**
 * 稼働表の API（API キーで CSV を取る）。
 *
 * 見たいのは3つ。
 *  - 発行したキーで、画面と同じ CSV が取れる（保存した既定値も効く）
 *  - キーでできるのは取得だけで、Cookie・不正なキー・無効化したキーでは入れない
 *  - 平文はどこにも残らない（DB にはハッシュだけ、画面は一度だけ）
 */

const E2E_SECRET = 'e2e-secret';
const TZ_OFFSET = 9;

const targetMonth = previousMonth(new Date(), 'Asia/Tokyo'); // Free の対象内
const [year, month] = targetMonth.split('-').map(Number);
const at = (h: number, m: number) => Date.UTC(year, month - 1, 15, h - TZ_OFFSET, m) / 1000;

// flow.test と同じ固定値。同じ数字が API から出ることを確かめる
const FIXTURE = [at(9, 30), at(10, 15), at(11, 0), at(13, 0), at(13, 30)];
const EXPECTED = { date: `${targetMonth}-15`, start: '9:26', end: '13:34', breakRange: '11:04-12:56' };

/** kot-autofill など、CSV を読む側が列名で探す前提の列 */
const HEADER = '日付,稼働開始,稼働終了,休憩回数,休憩合計,実働時間,イベント数,作業の材料,休憩時間帯';

let app: App;
let stub: ReturnType<typeof startSlackStub>;

beforeAll(async () => {
	stub = startSlackStub(FIXTURE);
	app = await startApp({
		SLACK_API_BASE: stub.url,
		E2E_LOGIN_SECRET: E2E_SECRET,
		...githubAppEnv(),
		ENFORCE_PLAN_LIMITS: 'true'
	});
}, 120_000);

afterAll(() => {
	app?.close();
	stub?.close();
});

/** Cookie を持たない素の呼び出し。機械から叩くのと同じ形。 */
const api = (path: string, headers: Record<string, string> = {}) =>
	fetch(app.origin + path, { headers, redirect: 'manual' });

const bearer = (key: string) => ({ Authorization: `Bearer ${key}` });

/** アカウント画面で発行し、一度だけ出る平文を HTML から拾う。 */
async function issueKey(c: Client): Promise<string> {
	const res = await c.post('/account?/apiKeyCreate');
	const key = res.html.match(/wl_[A-Za-z0-9_-]{43}/)?.[0];
	if (!key) throw new Error(`キーが画面に出ていません (status ${res.status})`);
	return key;
}

async function login(email: string, connect = true): Promise<Client> {
	const c = new Client(app.origin);
	await c.post('/auth/e2e', { secret: E2E_SECRET, email });
	if (connect) await c.post('/connect?/slack', { token: 'xoxp-e2e-token' });
	return c;
}

const readDb = <T>(fn: (db: Database) => T): T => {
	const db = new Database(app.dbPath, { readonly: true });
	try {
		return fn(db);
	} finally {
		db.close();
	}
};

describe('API キーの発行', () => {
	it('未ログインでは発行できない', async () => {
		const res = await new Client(app.origin).post('/account?/apiKeyCreate');
		expect(res.status).toBe(303);
		expect(res.location).toBe('/');
	});

	it('発行したキーは一度だけ表示され、DB には平文が残らない', async () => {
		const c = await login('api@example.com');
		const key = await issueKey(c);

		// 開き直すと先頭部分だけ。平文はもう出ない
		const again = await c.get('/account');
		expect(again.html).not.toContain(key);
		expect(text(again.html)).toContain(`${key.slice(0, 10)}…`);
		expect(text(again.html)).toContain('まだ使われていません');

		const row = readDb(
			(db) =>
				db.query('SELECT key_hash, prefix, last_used_at FROM api_keys').get() as {
					key_hash: string;
					prefix: string;
					last_used_at: number | null;
				}
		);
		expect(row.key_hash).toMatch(/^[0-9a-f]{64}$/);
		expect(row.key_hash).not.toBe(key);
		expect(row.prefix).toBe(key.slice(0, 10));
		expect(row.last_used_at).toBeNull();
	});
});

describe('CSV の取得', () => {
	let c: Client;
	let key: string;

	beforeAll(async () => {
		c = await login('csv@example.com');
		key = await issueKey(c);
	});

	it('画面と同じ数字の CSV が返り、最終利用日時が入る', async () => {
		const res = await api(`/api/reports/${targetMonth}.csv`, bearer(key));
		expect(res.status).toBe(200);
		expect(res.headers.get('content-type')).toContain('text/csv');
		expect(res.headers.get('content-disposition')).toContain(`worklog-${targetMonth}.csv`);
		// 稼働表は保存しない。途中の CDN にも残させない
		expect(res.headers.get('cache-control')).toBe('private, no-store');

		const lines = (await res.text()).trim().split('\n');
		expect(lines[0]).toBe(HEADER);
		expect(lines[1]).toContain(`${EXPECTED.date},${EXPECTED.start},${EXPECTED.end},`);
		expect(lines[1]).toContain(EXPECTED.breakRange);
		expect(lines.at(-1)).toMatch(/^合計,/);

		const used = readDb(
			(db) =>
				db
					.query(
						"SELECT last_used_at FROM api_keys WHERE user_id = (SELECT user_id FROM identities WHERE email = 'csv@example.com')"
					)
					.get() as { last_used_at: number | null }
		);
		expect(used.last_used_at).not.toBeNull();
		expect(text((await c.get('/account')).html)).not.toContain('まだ使われていません');
	}, 30_000);

	it('保存した既定値とクエリの上書きが、画面と同じように効く', async () => {
		// 休憩の閾値を3時間にすると昼休みが休憩にならず、休憩合計が 0:00 になる
		await c.post('/settings/defaults', { next: '/account', break: '180', perMsg: '15', tz: 'Asia/Tokyo' });
		const saved = (await (await api(`/api/reports/${targetMonth}.csv`, bearer(key))).text()).split('\n')[1];
		expect(saved.split(',')[4]).toBe('0:00'); // 休憩合計

		// クエリは保存値より優先
		const overridden = (
			await (await api(`/api/reports/${targetMonth}.csv?break=45`, bearer(key))).text()
		).split('\n')[1];
		expect(overridden).toContain(EXPECTED.breakRange);

		await c.post('/settings/defaults', { next: '/account', reset: '1' });
	}, 60_000);

	it('キー無し・不正なキー・Cookie だけでは 401', async () => {
		const none = await api(`/api/reports/${targetMonth}.csv`);
		expect(none.status).toBe(401);
		expect(none.headers.get('www-authenticate')).toContain('Bearer');
		expect(((await none.json()) as { error: string }).error).toContain('API キー');

		const wrong = await api(`/api/reports/${targetMonth}.csv`, bearer('wl_' + 'x'.repeat(43)));
		expect(wrong.status).toBe(401);

		const session = c.cookie('worklog_session');
		expect(session).toBeTruthy();
		const cookieOnly = await api(`/api/reports/${targetMonth}.csv`, {
			Cookie: `worklog_session=${session}`
		});
		expect(cookieOnly.status).toBe(401);

		// セッション ID を Bearer に入れても通らない（形が違うので索引にも流れない）
		const sessionAsBearer = await api(`/api/reports/${targetMonth}.csv`, bearer(session!));
		expect(sessionAsBearer.status).toBe(401);
	});

	it('不正な月・未来の月は 400、Free の対象外の月は 402（記録は残る）', async () => {
		expect((await api('/api/reports/2026-13.csv', bearer(key))).status).toBe(400);
		expect((await api('/api/reports/nonsense.csv', bearer(key))).status).toBe(400);

		const future = addMonths(currentMonth(new Date(), 'Asia/Tokyo'), 1);
		expect((await api(`/api/reports/${future}.csv`, bearer(key))).status).toBe(400);

		const locked = addMonths(targetMonth, -2);
		const res = await api(`/api/reports/${locked}.csv`, bearer(key));
		expect(res.status).toBe(402);
		expect(((await res.json()) as { error: string }).error).toContain('Pro');

		const hits = readDb((db) =>
			db
				.query('SELECT requested_month FROM paywall_hits')
				.all()
				.map((r) => (r as { requested_month: string }).requested_month)
		);
		expect(hits).toContain(locked);
	});

	it('連携が無ければ 409', async () => {
		const bare = await login('noconn@example.com', false);
		const res = await api(`/api/reports/${targetMonth}.csv`, bearer(await issueKey(bare)));
		expect(res.status).toBe(409);
	});
});

describe('再発行と無効化', () => {
	it('再発行すると古いキーはその場で使えなくなる', async () => {
		const c = await login('rotate@example.com');
		const first = await issueKey(c);
		expect((await api(`/api/reports/${targetMonth}.csv`, bearer(first))).status).toBe(200);

		const second = await issueKey(c);
		expect(second).not.toBe(first);
		expect((await api(`/api/reports/${targetMonth}.csv`, bearer(first))).status).toBe(401);
		expect((await api(`/api/reports/${targetMonth}.csv`, bearer(second))).status).toBe(200);

		// 1ユーザー1本。行が増えていない
		const n = readDb(
			(db) =>
				db
					.query(
						"SELECT COUNT(*) AS n FROM api_keys WHERE user_id = (SELECT user_id FROM identities WHERE email = 'rotate@example.com')"
					)
					.get() as { n: number }
		);
		expect(n.n).toBe(1);
	}, 30_000);

	it('無効化すると 401 になり、画面は発行前に戻る', async () => {
		const c = await login('revoke@example.com');
		const key = await issueKey(c);

		const res = await c.post('/account?/apiKeyRevoke');
		expect(res.status).toBe(200);
		expect(text(res.html)).toContain('API キーを無効化しました');
		expect(text((await c.get('/account')).html).match(/発行する/g)?.length).toBeGreaterThan(0);
		expect(text((await c.get('/account')).html)).not.toContain('再発行する');

		expect((await api(`/api/reports/${targetMonth}.csv`, bearer(key))).status).toBe(401);
	});

	it('アカウントを削除するとキーも消える', async () => {
		const c = await login('gone@example.com');
		const key = await issueKey(c);
		await c.post('/account/delete', { confirm: 'gone@example.com' });

		expect((await api(`/api/reports/${targetMonth}.csv`, bearer(key))).status).toBe(401);
		const orphans = readDb(
			(db) =>
				db.query('SELECT COUNT(*) AS n FROM api_keys WHERE user_id NOT IN (SELECT id FROM users)').get() as {
					n: number;
				}
		);
		expect(orphans.n).toBe(0);
	}, 30_000);
});
