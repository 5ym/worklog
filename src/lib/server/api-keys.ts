import { db, nowSec } from './db';
import { bearerApiKey, hashApiKey, keyPrefix, newApiKey } from '#lib/worklog/api-key.js';

/**
 * 稼働表を外部から取るための API キー（[0015](../../../docs/decisions/0015-report-api.md)）。
 *
 * - **平文は保存しない。** 発行時に一度だけ返し、DB には SHA-256 だけを置く
 * - ユーザーにつき1本。再発行は上書きで、古いキーはその瞬間に使えなくなる
 * - できるのは稼働表の取得だけ。連携やアカウントの操作には使えない
 */

export interface ApiKeyInfo {
	/** 画面で見分けるための先頭部分（`wl_ab12cd3`） */
	prefix: string;
	createdAt: number;
	lastUsedAt: number | null;
}

export function getApiKeyInfo(userId: string): ApiKeyInfo | null {
	const row = db()
		.prepare('SELECT prefix, created_at, last_used_at FROM api_keys WHERE user_id = ?')
		.get(userId) as { prefix: string; created_at: number; last_used_at: number | null } | null;
	if (!row) return null;
	return { prefix: row.prefix, createdAt: row.created_at, lastUsedAt: row.last_used_at };
}

/**
 * 発行（既にあれば差し替え）。返した平文はこの場で画面に出す以外に使わないこと。
 */
export function issueApiKey(userId: string): string {
	const key = newApiKey();
	db()
		.prepare(
			`INSERT INTO api_keys (user_id, key_hash, prefix, created_at, last_used_at)
			 VALUES (?, ?, ?, ?, NULL)
			 ON CONFLICT (user_id)
			 DO UPDATE SET key_hash = excluded.key_hash,
			               prefix = excluded.prefix,
			               created_at = excluded.created_at,
			               last_used_at = NULL`
		)
		.run(userId, hashApiKey(key), keyPrefix(key), nowSec());
	return key;
}

export function revokeApiKey(userId: string): boolean {
	const info = db().prepare('DELETE FROM api_keys WHERE user_id = ?').run(userId);
	return Number(info.changes ?? 0) > 0;
}

/**
 * `Authorization` ヘッダーからユーザーを引く。合わなければ null。
 * 使えたら最終利用日時を更新する（「もう使っていないキー」を本人が見分けるため）。
 */
export function resolveApiKey(authorization: string | null): string | null {
	const key = bearerApiKey(authorization);
	if (!key) return null;

	const conn = db();
	const row = conn
		.prepare('SELECT user_id FROM api_keys WHERE key_hash = ?')
		.get(hashApiKey(key)) as { user_id: string } | null;
	if (!row) return null;

	conn.prepare('UPDATE api_keys SET last_used_at = ? WHERE user_id = ?').run(nowSec(), row.user_id);
	return row.user_id;
}
