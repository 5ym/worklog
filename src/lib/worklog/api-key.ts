import { createHash, randomBytes } from 'node:crypto';

/**
 * 稼働表を外部（cron・GitHub Actions）から取るための API キー。
 * 生成・ハッシュ・形の判定だけをここに置き、保存は #lib/server/api-keys が担う。
 *
 * 形式: `wl_` + 32バイトの乱数を base64url にした43文字。
 * 先頭の `wl_` は「何のキーか」を人が見て分かるようにするためで、
 * 漏えい検知（GitHub の secret scanning 等）に登録するときの目印にもなる。
 */

export const API_KEY_PREFIX = 'wl_';
const RANDOM_BYTES = 32;

/** 表示に使う先頭部分の長さ（`wl_` を含む）。`wl_ab12cd3…` のように出す。 */
const SHOWN_LENGTH = 10;

const API_KEY_SHAPE = /^wl_[A-Za-z0-9_-]{43}$/;

export function newApiKey(): string {
	return API_KEY_PREFIX + randomBytes(RANDOM_BYTES).toString('base64url');
}

/**
 * 保存用のハッシュ。SHA-256 の hex。
 *
 * bcrypt 等の遅いハッシュにしていないのは意図的。パスワードと違ってキーは
 * 256ビットの乱数なので総当たりが成立せず、遅くする理由がない。
 * 速いハッシュなら決定的なので、そのまま UNIQUE 索引で引ける。
 */
export function hashApiKey(key: string): string {
	return createHash('sha256').update(key, 'utf8').digest('hex');
}

/** 画面に出す先頭部分。これだけでは何もできないので保存してよい。 */
export function keyPrefix(key: string): string {
	return key.slice(0, SHOWN_LENGTH);
}

/**
 * 形が API キーかどうか。DB を引く前に落として、Cookie の値などを誤って
 * ハッシュ索引に流さないようにする。
 */
export function looksLikeApiKey(value: string): boolean {
	return API_KEY_SHAPE.test(value);
}

/** `Authorization: Bearer <key>` からキーを取り出す。形が違えば null。 */
export function bearerApiKey(authorization: string | null): string | null {
	if (!authorization) return null;
	const m = authorization.match(/^Bearer\s+(\S+)\s*$/i);
	if (!m) return null;
	return looksLikeApiKey(m[1]) ? m[1] : null;
}
