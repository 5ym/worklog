import { afterAll, beforeAll, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { Client, startApp, startSlackStub, tableRows, text, type App } from './helpers';
import { previousMonth } from '../src/lib/worklog/dates';

/**
 * 管理画面。権限が無ければ存在自体を伏せる（404）ことと、
 * 資格情報が絶対に出ないことを確認する。
 */

const E2E_SECRET = 'e2e-secret';

let app: App;
let stub: ReturnType<typeof startSlackStub>;

beforeAll(async () => {
	stub = startSlackStub([]);
	app = await startApp({
		SLACK_API_BASE: stub.url,
		E2E_LOGIN_SECRET: E2E_SECRET,
		ADMIN_GITHUB_LOGINS: 'bossuser, byemail@example.com'
	});
}, 150_000);

afterAll(() => {
	app?.close();
	stub?.close();
});

it('未ログインでは 404（存在を伏せる）', async () => {
	expect((await new Client(app.origin).get('/admin')).status).toBe(404);
});

it('一般ユーザーでは 404、ナビにも出ない', async () => {
	const c = new Client(app.origin);
	await c.post('/auth/e2e', { secret: E2E_SECRET, email: 'plain@example.com', login: 'plain' });

	expect((await c.get('/admin')).status).toBe(404);
	expect(text((await c.get('/')).html)).not.toContain('>管理<');
});

it('許可リストの login なら入れる', async () => {
	const c = new Client(app.origin);
	await c.post('/auth/e2e', { secret: E2E_SECRET, email: 'boss@example.com', login: 'bossuser' });

	const res = await c.get('/admin');
	expect(res.status).toBe(200);

	const body = text(res.html);
	expect(body).toContain('繋ぎたいサービスの要望');
	expect(body).toContain('推定パラメータの分布');
	expect(body).toContain('最近のユーザー');
});

it('大文字小文字を無視して判定する', async () => {
	const c = new Client(app.origin);
	await c.post('/auth/e2e', { secret: E2E_SECRET, email: 'boss2@example.com', login: 'BossUser' });
	expect((await c.get('/admin')).status).toBe(200);
});

it('要望が管理画面に出る。資格情報は出ない', async () => {
	const user = new Client(app.origin);
	await user.post('/auth/e2e', { secret: E2E_SECRET, email: 'req@example.com', login: 'req' });
	await user.post('/connect?/slack', { token: 'xoxp-secret-token-value' });
	await user.post('/connect?/sourceRequest', { body: 'Chatwork を繋ぎたい' });

	const admin = new Client(app.origin);
	await admin.post('/auth/e2e', { secret: E2E_SECRET, email: 'boss@example.com', login: 'bossuser' });
	const html = (await admin.get('/admin')).html;

	expect(text(html)).toContain('Chatwork を繋ぎたい');
	expect(text(html)).toContain('req@example.com');
	// トークンの平文も暗号文も画面には出さない
	expect(html).not.toContain('xoxp-secret-token-value');
	expect(html).not.toContain('xoxp-');
});

it('ADMIN_GITHUB_LOGINS が空なら誰も入れない', async () => {
	const locked = await startApp({ E2E_LOGIN_SECRET: E2E_SECRET });
	try {
		const c = new Client(locked.origin);
		await c.post('/auth/e2e', { secret: E2E_SECRET, email: 'boss@example.com', login: 'bossuser' });
		expect((await c.get('/admin')).status).toBe(404);
	} finally {
		locked.close();
	}
}, 180_000);

it('管理画面から一般ユーザーを管理者に引き上げられる', async () => {
	// 昇格される側を先に作る
	const plain = new Client(app.origin);
	await plain.post('/auth/e2e', { secret: E2E_SECRET, email: 'promote@example.com', login: 'promote' });
	expect((await plain.get('/admin')).status).toBe(404);

	const db = new Database(app.dbPath, { readonly: true });
	const targetId = (
		db.query("SELECT user_id FROM identities WHERE email = 'promote@example.com'").get() as {
			user_id: string;
		}
	).user_id;
	db.close();

	// 管理者が引き上げる
	const admin = new Client(app.origin);
	await admin.post('/auth/e2e', { secret: E2E_SECRET, email: 'boss@example.com', login: 'bossuser' });
	const res = await admin.post('/admin?/role', { userId: targetId, grant: '1' });
	expect(text(res.html)).toContain('管理者にしました');

	// 引き上げられた側が入れるようになる（セッションは張り直さない）
	expect((await plain.get('/admin')).status).toBe(200);
	expect(text((await plain.get('/')).html)).toContain('管理');

	// 外すと戻る
	await admin.post('/admin?/role', { userId: targetId, grant: '0' });
	expect((await plain.get('/admin')).status).toBe(404);
});

it('自分自身の権限は変更できない', async () => {
	const admin = new Client(app.origin);
	await admin.post('/auth/e2e', { secret: E2E_SECRET, email: 'boss@example.com', login: 'bossuser' });

	const db = new Database(app.dbPath, { readonly: true });
	const selfId = (
		db.query("SELECT user_id FROM identities WHERE email = 'boss@example.com'").get() as {
			user_id: string;
		}
	).user_id;
	db.close();

	const res = await admin.post('/admin?/role', { userId: selfId, grant: '0' });
	expect(text(res.html)).toContain('自分自身の権限は変更できません');
	expect((await admin.get('/admin')).status).toBe(200); // まだ入れる
});

it('管理者でない人は付け外しできない', async () => {
	const plain = new Client(app.origin);
	await plain.post('/auth/e2e', { secret: E2E_SECRET, email: 'nope@example.com', login: 'nope' });

	const res = await plain.post('/admin?/role', { userId: 'whatever', grant: '1' });
	expect(res.status).toBe(404); // 存在自体を伏せる
});

it('許可リスト由来の管理者はフラグを外しても権限が残る', async () => {
	// bossuser は ADMIN_GITHUB_LOGINS 由来。DB のフラグを直接落としても入れる。
	const db = new Database(app.dbPath);
	db.query(
		"UPDATE users SET is_admin = 0 WHERE id IN (SELECT user_id FROM identities WHERE email = 'boss@example.com')"
	).run();
	db.close();

	const admin = new Client(app.origin);
	await admin.post('/auth/e2e', { secret: E2E_SECRET, email: 'boss@example.com', login: 'bossuser' });
	expect((await admin.get('/admin')).status).toBe(200);
});

it('login が空でもメールで管理者と判定される（列を後から足した既存ユーザー向け）', async () => {
	const c = new Client(app.origin);
	// login を空文字にして、列が無かった時代のレコードを再現する
	await c.post('/auth/e2e', {
		secret: E2E_SECRET,
		email: 'byemail@example.com',
		login: ''
	});

	const db = new Database(app.dbPath, { readonly: true });
	const row = db
		.query("SELECT login FROM identities WHERE email = 'byemail@example.com'")
		.get() as { login: string | null };
	db.close();
	expect(row.login).toBeFalsy(); // login は空

	expect((await c.get('/admin')).status).toBe(200); // それでも入れる
});

it('プラン制限の状態が管理画面に出る（切り替えはできない）', async () => {
	const admin = new Client(app.origin);
	await admin.post('/auth/e2e', { secret: E2E_SECRET, email: 'boss@example.com', login: 'bossuser' });

	const html = (await admin.get('/admin')).html;
	const body = text(html);

	// このアプリは ENFORCE_PLAN_LIMITS を指定していない＝既定で適用される
	expect(body).toContain('適用中');
	expect(body).not.toContain('早期利用期間（未適用）');
	expect(body).toContain('ENFORCE_PLAN_LIMITS');

	// 課金の可否を決めるスイッチを web から触れるようにはしない
	expect(html).not.toContain('name="enforcePlanLimits"');
	expect(html).not.toContain('?/enforce');
});

it('到達率に生成の記録が出る（稼働表の中身は保存しない）', async () => {
	const user = new Client(app.origin);
	await user.post('/auth/e2e', { secret: E2E_SECRET, email: 'funnel@example.com' });
	await user.post('/connect?/slack', { token: 'xoxp-e2e-token' });
	await user.get(`/reports/${previousMonth(new Date(), 'Asia/Tokyo')}`);

	// 記録されるのは「いつ・誰が・どの月を・どのソースで」と件数だけ
	const db = new Database(app.dbPath, { readonly: true });
	const runs = db.query('SELECT * FROM report_runs').all() as Record<string, unknown>[];
	db.close();

	expect(runs.length).toBeGreaterThan(0);
	// 保存する列はこれだけ。開始・終了・実働などの結果は持たない。
	expect(Object.keys(runs[0]).sort()).toEqual(
		['connections', 'created_at', 'event_count', 'id', 'month', 'sources', 'user_id'].sort()
	);
	// このスタブは活動を返さないので「生成したが0件」になる。
	// これを「生成した人」と区別できることが、到達率で一番見たい差。
	expect(Number(runs[0].event_count)).toBe(0);
	expect(Number(runs[0].connections)).toBe(1);

	const admin = new Client(app.origin);
	await admin.post('/auth/e2e', { secret: E2E_SECRET, email: 'boss@example.com', login: 'bossuser' });
	const body = text((await admin.get('/admin')).html);
	expect(body).toContain('到達率');
	expect(body).toContain('稼働表を生成した');
	expect(body).toContain('活動が1件以上あった');

	// 生成はしたが活動は0件、という状態が数字として出ている
	const rows = tableRows((await admin.get('/admin')).html);
	const generated = rows.find((r) => r[0] === '稼働表を生成した');
	const withEvents = rows.find((r) => r[0] === '活動が1件以上あった');
	expect(Number(generated?.[1])).toBeGreaterThan(0);
	expect(Number(withEvents?.[1])).toBe(0);
	// 稼働表の生成を挟むので、api.test.ts の生成と同じく既定の 5 秒より長く待つ。
	// 時間切れになると bun がアプリのプロセスごと止め、後ろのテストまで接続を切られて落ちる
}, 30_000);

it('対応が済んだ要望を消せる（消したものだけが消える）', async () => {
	const user = new Client(app.origin);
	await user.post('/auth/e2e', { secret: E2E_SECRET, email: 'del@example.com', login: 'del' });
	await user.post('/connect?/sourceRequest', { body: 'Notion を繋ぎたい' });
	await user.post('/connect?/sourceRequest', { body: 'Asana を繋ぎたい' });

	const admin = new Client(app.origin);
	await admin.post('/auth/e2e', { secret: E2E_SECRET, email: 'boss@example.com', login: 'bossuser' });

	const db = new Database(app.dbPath, { readonly: true });
	const id = (
		db.query("SELECT id FROM source_requests WHERE body = 'Notion を繋ぎたい'").get() as {
			id: string;
		}
	).id;
	db.close();

	const after = text((await admin.post('/admin?/deleteRequest', { id })).html);
	expect(after).toContain('要望を消しました');
	expect(after).not.toContain('Notion を繋ぎたい');
	// 残りは消えない
	expect(after).toContain('Asana を繋ぎたい');

	// 存在しない ID では何も起きない
	const bogus = text((await admin.post('/admin?/deleteRequest', { id: 'nope' })).html);
	expect(bogus).toContain('見つかりませんでした');
});

it('一般ユーザーは要望を消せない（404）', async () => {
	const user = new Client(app.origin);
	await user.post('/auth/e2e', { secret: E2E_SECRET, email: 'nodel@example.com', login: 'nodel' });
	await user.post('/connect?/sourceRequest', { body: 'Figma を繋ぎたい' });

	const db = new Database(app.dbPath, { readonly: true });
	const id = (
		db.query("SELECT id FROM source_requests WHERE body = 'Figma を繋ぎたい'").get() as {
			id: string;
		}
	).id;
	db.close();

	expect((await user.post('/admin?/deleteRequest', { id })).status).toBe(404);

	const admin = new Client(app.origin);
	await admin.post('/auth/e2e', { secret: E2E_SECRET, email: 'boss@example.com', login: 'bossuser' });
	expect(text((await admin.get('/admin')).html)).toContain('Figma を繋ぎたい');
});
