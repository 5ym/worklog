import { afterAll, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startApp, type App } from './helpers';

/**
 * マイグレーションの「更新経路」。
 *
 * 他の E2E はまっさらな DB で起動するので、既存データに対する ALTER が壊れても気づけない。
 * ここでは v1 のスキーマとデータを作ってから起動し、最新まで上がってデータが残ることを確認する。
 *
 * v1 の SQL はここに写してある（意図的な重複）。db.ts 側を書き換えても、
 * 過去に配布された形はこれだったという事実は変わらないため。
 */

const V1_SCHEMA = `
CREATE TABLE users (
  id          TEXT PRIMARY KEY,
  created_at  INTEGER NOT NULL
);
CREATE TABLE identities (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider         TEXT NOT NULL,
  provider_user_id TEXT NOT NULL,
  email            TEXT,
  display_name     TEXT,
  avatar_url       TEXT,
  created_at       INTEGER NOT NULL,
  UNIQUE (provider, provider_user_id)
);
CREATE INDEX idx_identities_user ON identities(user_id);
CREATE TABLE sessions (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at  INTEGER NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX idx_sessions_user ON sessions(user_id);
CREATE TABLE source_credentials (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL,
  secret      TEXT NOT NULL,
  meta        TEXT NOT NULL DEFAULT '{}',
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  UNIQUE (user_id, kind)
);
PRAGMA user_version = 1;
`;

const dir = mkdtempSync(join(tmpdir(), 'worklog-migrate-'));
const dbPath = join(dir, 'worklog.db');
let app: App | undefined;

afterAll(() => {
	app?.close();
	rmSync(dir, { recursive: true, force: true });
});

it('v1 のデータを保ったまま最新まで上がる', async () => {
	// --- v1 の状態を作る ---
	const seed = new Database(dbPath, { create: true });
	seed.exec(V1_SCHEMA);
	seed.query('INSERT INTO users (id, created_at) VALUES (?, ?)').run('u_old', 1000);
	seed
		.query(
			`INSERT INTO identities (id, user_id, provider, provider_user_id, email, display_name, avatar_url, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
		)
		.run('i_old', 'u_old', 'github', '1', 'old@example.com', 'Old User', null, 1000);
	seed
		.query(
			'INSERT INTO source_credentials (id, user_id, kind, secret, meta, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
		)
		.run('c_old', 'u_old', 'slack', 'v1.enc', '{"teamName":"旧WS"}', 1000, 1000);
	expect((seed.query('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(1);
	seed.close();

	// --- 起動してマイグレーションを走らせる ---
	app = await startApp({ DATABASE_PATH: dbPath, E2E_LOGIN_SECRET: 'e2e-secret' });

	const db = new Database(dbPath, { readonly: true });

	// 最新版まで上がっている
	const version = (db.query('PRAGMA user_version').get() as { user_version: number }).user_version;
	expect(version).toBeGreaterThanOrEqual(4);

	// 既存データが残っている
	expect(db.query('SELECT COUNT(*) AS n FROM users').get()).toEqual({ n: 1 });
	expect(
		(db.query("SELECT email FROM identities WHERE user_id = 'u_old'").get() as { email: string })
			.email
	).toBe('old@example.com');
	expect(
		(db.query("SELECT secret FROM source_credentials WHERE id = 'c_old'").get() as {
			secret: string;
		}).secret
	).toBe('v1.enc');

	// 追加された列が既定値で入っている（既存行が壊れていない）
	const user = db.query("SELECT plan, cancel_at_period_end, stripe_customer_id FROM users WHERE id = 'u_old'").get() as {
		plan: string;
		cancel_at_period_end: number;
		stripe_customer_id: string | null;
	};
	expect(user.plan).toBe('free');
	expect(user.cancel_at_period_end).toBe(0);
	expect(user.stripe_customer_id).toBeNull();

	// 追加されたテーブルが存在する
	const tables = db
		.query("SELECT name FROM sqlite_master WHERE type = 'table'")
		.all()
		.map((r) => (r as { name: string }).name);
	expect(tables).toContain('paywall_hits');
	expect(tables).toContain('processed_webhooks');
	expect(tables).toContain('user_settings');

	db.close();
}, 120_000);

it('もう一度起動しても二重適用にならない', async () => {
	const again = await startApp({ DATABASE_PATH: dbPath, E2E_LOGIN_SECRET: 'e2e-secret' });
	try {
		const db = new Database(dbPath, { readonly: true });
		const version = (db.query('PRAGMA user_version').get() as { user_version: number })
			.user_version;
		expect(version).toBeGreaterThanOrEqual(4);
		expect(db.query('SELECT COUNT(*) AS n FROM users').get()).toEqual({ n: 1 });
		db.close();
	} finally {
		again.close();
	}
}, 120_000);
