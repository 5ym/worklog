import type { Cookies } from '@sveltejs/kit';
import { db, nowSec } from './db';
import { randomId } from './crypto';
import { notifyEvent } from './notify';
import { maskEmail } from '#lib/worklog/redact.js';

export const SESSION_COOKIE = 'worklog_session';
const SESSION_TTL_SEC = 60 * 60 * 24 * 30; // 30日

export interface SessionUser {
	id: string;
	email: string | null;
	displayName: string | null;
	avatarUrl: string | null;
	/** GitHub の login。管理者判定に使う（表示名は本名が入りうるので使わない） */
	login: string | null;
}

export type IdentityProvider = 'github' | 'google';

export interface ExternalIdentity {
	provider: IdentityProvider;
	providerUserId: string;
	login: string | null;
	email: string | null;
	/**
	 * メールが提供元で確認済みか。**紐づけの可否がここで決まる。**
	 * 未確認のメールで既存ユーザーに紐づけると、他人のメールを名乗るだけで入れてしまう。
	 */
	emailVerified: boolean;
	displayName: string | null;
	avatarUrl: string | null;
}

/**
 * 外部 ID でユーザーを引き当てる。無ければ users と identities を同時に作る。
 * users を provider から切り離してあるので、後から別プロバイダを同一ユーザーに足せる。
 */
/**
 * 確認済みメールが一致する既存ユーザーを探す。
 *
 * 相手側も確認済みであることを要求する。片側だけの一致で結ぶと、
 * 「未確認のまま他人のメールを登録したアカウント」に、そのメールの本当の持ち主が
 * 吸い込まれる（あるいはその逆）経路ができる。
 */
function linkTarget(email: string): string | null {
	const row = db()
		.prepare(
			'SELECT user_id FROM identities WHERE email = ? AND email_verified = 1 ORDER BY created_at LIMIT 1'
		)
		.get(email) as { user_id: string } | undefined;
	return row?.user_id ?? null;
}

export function upsertUserByIdentity(identity: ExternalIdentity): string {
	const conn = db();
	const now = nowSec();

	const existing = conn
		.prepare('SELECT user_id FROM identities WHERE provider = ? AND provider_user_id = ?')
		.get(identity.provider, identity.providerUserId) as { user_id: string } | undefined;

	if (existing) {
		conn
			.prepare(
				`UPDATE identities SET email = ?, display_name = ?, avatar_url = ?, login = ?, email_verified = ?
				 WHERE provider = ? AND provider_user_id = ?`
			)
			.run(
				identity.email,
				identity.displayName,
				identity.avatarUrl,
				identity.login,
				identity.emailVerified ? 1 : 0,
				identity.provider,
				identity.providerUserId
			);
		return existing.user_id;
	}

	// 別のログイン手段で既に登録している人なら、同じユーザーに足す。
	// **両方のメールが確認済みのときだけ。** GitHub で登録した人が Google で入り直したときに
	// 空のアカウントに落ちるのを防ぐのが目的だが、ここを緩めると乗っ取りの経路になる。
	const linked = identity.emailVerified && identity.email ? linkTarget(identity.email) : null;

	const userId = linked ?? randomId();
	if (!linked) conn.prepare('INSERT INTO users (id, created_at) VALUES (?, ?)').run(userId, now);
	conn
		.prepare(
			`INSERT INTO identities (id, user_id, provider, provider_user_id, email, display_name, avatar_url, login, email_verified, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
		)
		.run(
			randomId(),
			userId,
			identity.provider,
			identity.providerUserId,
			identity.email,
			identity.displayName,
			identity.avatarUrl,
			identity.login,
			identity.emailVerified ? 1 : 0,
			now
		);

	// 既存アカウントに足しただけなら登録ではない
	if (linked) return userId;

	// 新規登録を通知する。ログインは通知しない（毎回来ると見なくなる）。
	// 通算の人数を添えるのは、早期利用期間の終了条件が「生成できた人が30人」だから。
	// 数字が動くのを見ていたい。
	const total = (
		conn.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number } | null
	)?.n;
	notifyEvent('新規登録', [
		{ title: '通算', value: `${total ?? '?'} 人目` },
		{ title: '認証', value: identity.provider },
		{ title: '表示名', value: identity.login ?? identity.displayName ?? '(なし)' },
		{ title: 'メール', value: maskEmail(identity.email) }
	]);

	return userId;
}

export function createSession(userId: string): { id: string; expiresAt: number } {
	const id = randomId(32);
	const expiresAt = nowSec() + SESSION_TTL_SEC;
	db()
		.prepare('INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
		.run(id, userId, expiresAt, nowSec());
	return { id, expiresAt };
}

export function resolveSession(sessionId: string | undefined): SessionUser | null {
	if (!sessionId) return null;
	const conn = db();
	const row = conn
		.prepare(
			`SELECT s.user_id, s.expires_at, i.email, i.display_name, i.avatar_url, i.login
			 FROM sessions s
			 JOIN identities i ON i.user_id = s.user_id
			 WHERE s.id = ?
			 ORDER BY i.created_at ASC
			 LIMIT 1`
		)
		.get(sessionId) as
		| {
				user_id: string;
				expires_at: number;
				email: string | null;
				display_name: string | null;
				avatar_url: string | null;
				login: string | null;
		  }
		| undefined;

	if (!row) return null;
	if (row.expires_at < nowSec()) {
		conn.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);
		return null;
	}

	return {
		id: row.user_id,
		email: row.email,
		displayName: row.display_name,
		avatarUrl: row.avatar_url,
		login: row.login
	};
}

export function deleteSession(sessionId: string): void {
	db().prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);
}

export function setSessionCookie(cookies: Cookies, id: string, expiresAt: number): void {
	cookies.set(SESSION_COOKIE, id, {
		path: '/',
		httpOnly: true,
		sameSite: 'lax',
		secure: !import.meta.env.DEV,
		expires: new Date(expiresAt * 1000)
	});
}

export function clearSessionCookie(cookies: Cookies): void {
	cookies.delete(SESSION_COOKIE, { path: '/' });
}
