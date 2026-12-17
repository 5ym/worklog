import { describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MIGRATIONS, migrate } from './migrations';

/**
 * マイグレータの同時実行。以前は E2E でアプリを2つ立てて確認していたが、
 * 同じディレクトリで vite dev を並走させると .svelte-kit と依存最適化で
 * 競合して不安定だった。ここは実物のマイグレーションを直接呼ぶので速くて確実。
 */

const withDb = <T>(fn: (path: string) => T): T => {
	const dir = mkdtempSync(join(tmpdir(), 'worklog-mig-'));
	try {
		return fn(join(dir, 'test.db'));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
};

const open = (path: string) => {
	const db = new Database(path, { create: true });
	db.exec('PRAGMA journal_mode = WAL');
	db.exec('PRAGMA busy_timeout = 15000');
	return db;
};

const version = (db: Database) =>
	(db.query('PRAGMA user_version').get() as { user_version: number }).user_version;

const tables = (db: Database) =>
	db
		.query("SELECT name FROM sqlite_master WHERE type = 'table'")
		.all()
		.map((r) => (r as { name: string }).name);

describe('migrate', () => {
	it('まっさらな DB を最新まで上げる', () => {
		withDb((path) => {
			const db = open(path);
			migrate(db);

			expect(version(db)).toBe(MIGRATIONS.length);
			for (const t of ['users', 'identities', 'sessions', 'source_credentials', 'user_settings']) {
				expect(tables(db)).toContain(t);
			}
			db.close();
		});
	});

	it('二重に呼んでも何も起きない', () => {
		withDb((path) => {
			const db = open(path);
			migrate(db);
			const before = tables(db).sort();

			migrate(db);
			expect(version(db)).toBe(MIGRATIONS.length);
			expect(tables(db).sort()).toEqual(before);
			db.close();
		});
	});

	it('別の接続から同時に呼んでも二重適用にならない（ローリング更新の想定）', () => {
		withDb((path) => {
			// 2つの接続が同じ DB を同時に見る。BEGIN IMMEDIATE でロックを取らない実装だと
			// 両方が同じ user_version を読み、片方が「列が既にある」で落ちる。
			const a = open(path);
			const b = open(path);

			migrate(a);
			expect(() => migrate(b)).not.toThrow();

			expect(version(a)).toBe(MIGRATIONS.length);
			expect(version(b)).toBe(MIGRATIONS.length);
			expect(tables(a).filter((t) => t === 'users')).toHaveLength(1);

			a.close();
			b.close();
		});
	});

	it('途中のバージョンから続きだけを適用する', () => {
		withDb((path) => {
			const db = open(path);
			migrate(db, MIGRATIONS.slice(0, 2)); // 途中まで
			expect(version(db)).toBe(2);

			migrate(db); // 残りを適用
			expect(version(db)).toBe(MIGRATIONS.length);
			expect(tables(db)).toContain('user_settings');
			db.close();
		});
	});

	it('壊れたマイグレーションはロールバックし、バージョンを進めない', () => {
		withDb((path) => {
			const db = open(path);
			const broken = [...MIGRATIONS, 'THIS IS NOT SQL;'];

			expect(() => migrate(db, broken)).toThrow(/マイグレーションの適用に失敗/);
			// 直前までは適用済みで、壊れた分は進んでいない
			expect(version(db)).toBe(MIGRATIONS.length);
			db.close();
		});
	});
});

describe('9: 1ソース複数接続への移行', () => {
	it('既存の接続の external_key を meta から埋める', () => {
		withDb((path) => {
			const db = open(path);

			// 8 まで（= 複数接続に変える直前）だけ適用して、旧スキーマの行を作る
			migrate(db, MIGRATIONS.slice(0, 8));
			db.exec("INSERT INTO users (id, created_at) VALUES ('u1', 0)");
			const insert = db.prepare(
				`INSERT INTO source_credentials (id, user_id, kind, secret, meta, created_at, updated_at)
				 VALUES (?, 'u1', ?, 'enc', ?, 0, 0)`
			);
			insert.run('c1', 'slack', JSON.stringify({ teamId: 'T123', teamName: 'A社' }));
			insert.run('c2', 'github', JSON.stringify({ installationId: '999' }));
			insert.run('c3', 'backlog', JSON.stringify({ space: 'example.backlog.com' }));
			insert.run('c4', 'redmine', JSON.stringify({ baseUrl: 'https://rm.example' }));

			migrate(db, MIGRATIONS);

			const keys = db
				.query('SELECT id, external_key FROM source_credentials ORDER BY id')
				.all() as { id: string; external_key: string }[];
			expect(keys).toEqual([
				{ id: 'c1', external_key: 'T123' },
				{ id: 'c2', external_key: '999' },
				{ id: 'c3', external_key: 'example.backlog.com' },
				{ id: 'c4', external_key: 'https://rm.example' }
			]);

			// 同じ接続先はもう増やせない（貼り直しは更新になる）
			expect(() =>
				insertV2(db, 'c9', 'slack', 'T123')
			).toThrow();
			// 別のワークスペースなら追加できる
			insertV2(db, 'c9', 'slack', 'T456');
			expect(
				(db.query("SELECT COUNT(*) AS n FROM source_credentials WHERE kind = 'slack'").get() as {
					n: number;
				}).n
			).toBe(2);

			db.close();
		});
	});
});

const insertV2 = (db: Database, id: string, kind: string, key: string) =>
	db
		.prepare(
			`INSERT INTO source_credentials
			   (id, user_id, kind, external_key, secret, meta, created_at, updated_at)
			 VALUES (?, 'u1', ?, ?, 'enc', '{}', 0, 0)`
		)
		.run(id, kind, key);
