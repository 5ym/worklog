import { db, nowSec } from './db';
import { encryptSecret, decryptSecret, randomId } from './crypto';

// ソース種別はドメインの型なので #lib/worklog 側が正。ここでは再輸出だけする。
export type { SourceKind } from '#lib/worklog/entitlement.js';
import type { SourceKind } from '#lib/worklog/entitlement.js';

/**
 * 稼働ソースの資格情報。1ソースに複数の接続を持てる。
 *
 * 掛け持ちのエンジニアは常駐先ごとに別の Slack ワークスペースへ投稿しているので、
 * 1ソース1接続だとその分の稼働が丸ごと欠ける。GitHub App も個人と org の両方に
 * 入れることがあるので、同じ形で扱う。
 *
 * 同一性は externalKey（接続先の自然キー: Slack の team_id など）で見る。
 * トークンを貼り直しただけなら更新、別の接続先なら追加になる。
 */

export interface StoredCredential<M = Record<string, unknown>> {
	id: string;
	externalKey: string;
	secret: string;
	meta: M;
	createdAt: number;
	updatedAt: number;
}

/** 復号せずに扱える範囲。画面表示はこちらを使う。 */
export interface CredentialMeta<M = Record<string, unknown>> {
	id: string;
	externalKey: string;
	meta: M;
	createdAt: number;
	updatedAt: number;
}

interface Row {
	id: string;
	external_key: string;
	secret: string;
	meta: string;
	created_at: number;
	updated_at: number;
}

function rows(userId: string, kind: SourceKind): Row[] {
	return db()
		.prepare(
			`SELECT id, external_key, secret, meta, created_at, updated_at
			 FROM source_credentials WHERE user_id = ? AND kind = ?
			 ORDER BY created_at`
		)
		.all(userId, kind) as Row[];
}

/**
 * 接続を保存する。同じ externalKey が既にあれば更新、無ければ追加。
 * externalKey が空だと1接続しか持てない扱いになるので、必ず接続先を表す値を渡すこと。
 */
export function saveCredential(
	userId: string,
	kind: SourceKind,
	externalKey: string,
	secret: string,
	meta: object = {}
): void {
	const now = nowSec();
	db()
		.prepare(
			`INSERT INTO source_credentials
			   (id, user_id, kind, external_key, secret, meta, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT (user_id, kind, external_key)
			 DO UPDATE SET secret = excluded.secret,
			               meta = excluded.meta,
			               updated_at = excluded.updated_at`
		)
		.run(
			randomId(),
			userId,
			kind,
			externalKey,
			encryptSecret(secret),
			JSON.stringify(meta),
			now,
			now
		);
}

/** 集計で使う。復号するので画面表示には使わない。 */
export function listCredentials<M = Record<string, unknown>>(
	userId: string,
	kind: SourceKind
): StoredCredential<M>[] {
	return rows(userId, kind).map((r) => ({
		id: r.id,
		externalKey: r.external_key,
		secret: decryptSecret(r.secret),
		meta: JSON.parse(r.meta) as M,
		createdAt: r.created_at,
		updatedAt: r.updated_at
	}));
}

/** 復号せずに接続状況だけ知りたい場合(画面表示用) */
export function listCredentialMeta<M = Record<string, unknown>>(
	userId: string,
	kind: SourceKind
): CredentialMeta<M>[] {
	return rows(userId, kind).map((r) => ({
		id: r.id,
		externalKey: r.external_key,
		meta: JSON.parse(r.meta) as M,
		createdAt: r.created_at,
		updatedAt: r.updated_at
	}));
}

/** 接続を1件だけ消す。本人の行であることを条件に入れる（他人の接続を消させない）。 */
export function deleteCredentialById(userId: string, id: string): boolean {
	const res = db()
		.prepare('DELETE FROM source_credentials WHERE user_id = ? AND id = ?')
		.run(userId, id);
	return res.changes > 0;
}

/** そのソースの接続をすべて消す。 */
export function deleteCredential(userId: string, kind: SourceKind): void {
	db().prepare('DELETE FROM source_credentials WHERE user_id = ? AND kind = ?').run(userId, kind);
}

/**
 * そのソースの全接続を順に処理する。
 *
 * 並列にしないのは、同じ接続先へ同時に投げてレート制限を踏むのを避けるため。
 * 接続数は多くて数個なので、直列でも待ち時間は問題にならない。
 * 1接続で例外が出たら投げ直す（ソース単位の失敗として report 側が吸収する）。
 */
export async function forEachConnection<M, R>(
	userId: string,
	kind: SourceKind,
	fn: (cred: StoredCredential<M>) => Promise<R>,
	/** プランで使える連携に絞る。未指定なら全部。 */
	allowed?: Set<string>
): Promise<R[]> {
	const out: R[] = [];
	for (const cred of listCredentials<M>(userId, kind)) {
		if (allowed && !allowed.has(cred.id)) continue;
		out.push(await fn(cred));
	}
	return out;
}
