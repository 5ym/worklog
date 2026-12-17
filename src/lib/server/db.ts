import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DATABASE_PATH } from './env';
import { migrate } from './migrations';

/**
 * SQLite は bun 組み込みの bun:sqlite を使う(追加依存ゼロ・ネイティブビルド不要)。
 * ※ このアプリは bun で動かす。node には bun:sqlite が無いので起動しない。
 *
 * スキーマとマイグレータは ./migrations.ts。$env に依存させないため分けている。
 */

let instance: Database | null = null;

export function db(): Database {
	if (instance) return instance;

	if (DATABASE_PATH !== ':memory:') mkdirSync(dirname(DATABASE_PATH), { recursive: true });
	const conn = new Database(DATABASE_PATH, { create: true });
	conn.exec('PRAGMA journal_mode = WAL');
	conn.exec('PRAGMA foreign_keys = ON');
	// マイグレーションは他 Pod のロックを待つことがあるので長めに取る。
	// 通常運用の書き込みは短時間なので、この値で困らない。
	conn.exec('PRAGMA busy_timeout = 15000');
	migrate(conn);
	instance = conn;
	return conn;
}

export function nowSec(): number {
	return Math.floor(Date.now() / 1000);
}
