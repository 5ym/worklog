import { db } from './db';

/**
 * アカウントとひも付く全データを削除する。
 *
 * 預かっているのは「本人の Slack メッセージを検索できる鍵」なので、
 * 本人がいつでも完全に引き上げられる経路を必ず用意する。
 * FK が ON DELETE CASCADE なので users を消せば identities / sessions /
 * source_credentials / paywall_hits もすべて落ちる。
 */
export function deleteAccount(userId: string): void {
	const conn = db();
	conn.exec('BEGIN');
	try {
		conn.prepare('DELETE FROM users WHERE id = ?').run(userId);
		conn.exec('COMMIT');
	} catch (e) {
		conn.exec('ROLLBACK');
		throw e;
	}
}

/** 期限切れセッションの掃除。放置すると増え続けるだけなので起動時と定期に流す。 */
export function purgeExpiredSessions(nowSec: number): number {
	const info = db().prepare('DELETE FROM sessions WHERE expires_at < ?').run(nowSec);
	return Number(info.changes ?? 0);
}
