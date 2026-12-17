import { afterAll, beforeAll, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import {
	Client,
	loginWithGoogle,
	startApp,
	startGoogleLoginStub,
	tableRows,
	text,
	type App
} from './helpers';

/**
 * ログイン手段が2つになったので、**同じ人が2つのアカウントに割れない**ことを縛る。
 * ここが壊れると、GitHub で登録した人が Google で入り直した瞬間に
 * 連携も設定も消えたように見える。
 */

const E2E_SECRET = 'e2e-secret';

let app: App;
let google: ReturnType<typeof startGoogleLoginStub>;

beforeAll(async () => {
	google = startGoogleLoginStub({ sub: 'g-1', email: 'both@example.com' });
	app = await startApp({ E2E_LOGIN_SECRET: E2E_SECRET, ...google.env() });
}, 150_000);

afterAll(() => {
	app?.close();
	google?.close();
});

const userIds = (email: string) => {
	const db = new Database(app.dbPath, { readonly: true });
	const rows = db
		.query('SELECT DISTINCT user_id FROM identities WHERE email = ?')
		.all(email) as { user_id: string }[];
	db.close();
	return rows.map((r) => r.user_id);
};

it('ログイン画面に Google が上、GitHub が下で並ぶ', async () => {
	const html = (await new Client(app.origin).get('/login')).html;
	expect(html).toContain('/auth/google');
	expect(html).toContain('/auth/github');
	expect(html.indexOf('/auth/google')).toBeLessThan(html.indexOf('/auth/github'));
});

it('Google だけで新規登録できる', async () => {
	const c = new Client(app.origin);
	const res = await loginWithGoogle(c);
	expect(res.location).toBe('/');
	// ログイン済みとして扱われる（連携画面に入れる）
	expect((await c.get('/connect')).status).toBe(200);
});

it('GitHub で登録した人が Google で入っても同じアカウントになる', async () => {
	const c = new Client(app.origin);
	await c.post('/auth/e2e', {
		secret: E2E_SECRET,
		email: 'both@example.com',
		login: 'both',
		providerUserId: 'gh-both'
	});
	const before = userIds('both@example.com');
	expect(before.length).toBe(1);

	const c2 = new Client(app.origin);
	await loginWithGoogle(c2);

	// アカウントは増えない
	const after = userIds('both@example.com');
	expect(after.length).toBe(1);
	expect(after[0]).toBe(before[0]);

	// identities は2行（GitHub と Google）
	const db = new Database(app.dbPath, { readonly: true });
	const providers = db
		.query('SELECT provider FROM identities WHERE user_id = ? ORDER BY provider')
		.all(after[0]) as { provider: string }[];
	db.close();
	expect(providers.map((p) => p.provider)).toEqual(['github', 'google']);
});

it('未確認のメールでは既存アカウントに紐づかない', async () => {
	// 先に確認済みで登録しておく
	const owner = new Client(app.origin);
	await owner.post('/auth/e2e', {
		secret: E2E_SECRET,
		email: 'victim@example.com',
		login: 'victim',
		providerUserId: 'gh-victim'
	});
	const before = userIds('victim@example.com');
	expect(before.length).toBe(1);

	// 同じメールを名乗るが未確認のログイン
	const attacker = new Client(app.origin);
	await attacker.post('/auth/e2e', {
		secret: E2E_SECRET,
		email: 'victim@example.com',
		login: 'attacker',
		providerUserId: 'gh-attacker',
		emailVerified: '0'
	});

	// 別アカウントになる（乗っ取られない）
	const after = userIds('victim@example.com');
	expect(after.length).toBe(2);
});

it('Google ログインが未設定なら、その導線を出さない', async () => {
	const noGoogle = await startApp({ E2E_LOGIN_SECRET: E2E_SECRET });
	try {
		const html = (await new Client(noGoogle.origin).get('/login')).html;
		expect(html).not.toContain('/auth/google');
		expect(html).toContain('/auth/github');
	} finally {
		noGoogle.close();
	}
}, 180_000);

it('ログイン済みなら /login は素通りする', async () => {
	const c = new Client(app.origin);
	await c.post('/auth/e2e', { secret: E2E_SECRET, email: 'already@example.com' });
	const res = await c.get('/login');
	expect(res.status).toBe(303);
	expect(res.location).toBe('/');
});

it('state が一致しないログインは通さない', async () => {
	const c = new Client(app.origin);
	await c.get('/auth/google');
	const res = await c.get('/auth/google/callback?code=e2e-code&state=wrong');
	expect(res.status).toBe(400);
	expect(text(res.html)).toContain('state');
});

/**
 * ログイン手段が増えた副作用の回帰テスト。
 * identities を JOIN したままだと、1人が2行になって管理画面の {#each} のキーが衝突し、
 * **クライアント側の描画ごと落ちる**（画面遷移が効かなくなる形で出た）。
 */
it('2つのログイン手段を持つ人がいても管理画面が壊れない', async () => {
	const admin = await startApp({
		E2E_LOGIN_SECRET: E2E_SECRET,
		ADMIN_GITHUB_LOGINS: 'boss@example.com',
		...google.env()
	});
	try {
		// GitHub で登録 → Google で入り直して同じアカウントに紐づける
		const c = new Client(admin.origin);
		await c.post('/auth/e2e', {
			secret: E2E_SECRET,
			email: 'both@example.com',
			login: 'both',
			providerUserId: 'gh-both'
		});
		await loginWithGoogle(new Client(admin.origin));
		// 要望も1件出しておく（こちらも JOIN で二重になっていた）
		await c.post('/connect?/sourceRequest', { body: 'Notion を繋ぎたい' });

		const boss = new Client(admin.origin);
		await boss.post('/auth/e2e', { secret: E2E_SECRET, email: 'boss@example.com', login: 'boss' });
		const body = text((await boss.get('/admin')).html);

		// ログイン手段が2つ並ぶ行は1つだけ＝同じ人が2行に増えていない
		// （GROUP_CONCAT の順序は保証されないのでどちらの並びも許す）
		const providerCells = body.match(/github,google|google,github/g) ?? [];
		expect(providerCells.length).toBe(1);

		// 要望も1件だけ（こちらも JOIN で二重になっていた）
		expect(body.split('Notion を繋ぎたい').length - 1).toBe(1);

		// 到達率の「登録した」も1人として数える（github と google で2人にならない）
		expect(tableRows((await boss.get('/admin')).html)[0]).toEqual(['登録した', '2', '100%']);
	} finally {
		admin.close();
	}
}, 180_000);
