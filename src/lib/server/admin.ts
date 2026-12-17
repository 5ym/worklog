import { db } from './db';
import { ADMIN_IDENTIFIERS } from './env';
import type { SessionUser } from './auth';
import type { FunnelSnapshot } from '#lib/worklog/digest.js';

/**
 * 管理画面。要望とユーザーの状況を1画面で見るためのもの。
 *
 * これまで kubectl exec で SQL を叩いていたものを置き換える。
 * **資格情報は一切表示しない**（meta だけ）。復号する経路もここには置かない。
 */

/**
 * 環境変数の許可リストに載っているか。ここは DB を触られても消えない最後の砦。
 * login とメールのどちらでも一致すれば管理者とみなす（login は再ログインするまで空になりうる）。
 */
export function isAllowlisted(user: SessionUser | null): boolean {
	if (!user) return false;
	return [user.login, user.email]
		.filter((v): v is string => Boolean(v))
		.some((v) => ADMIN_IDENTIFIERS.includes(v.toLowerCase()));
}

export function isAdmin(user: SessionUser | null): boolean {
	if (!user) return false;
	if (isAllowlisted(user)) return true;

	const row = db().prepare('SELECT is_admin FROM users WHERE id = ?').get(user.id) as
		| { is_admin: number }
		| null;
	return Boolean(row?.is_admin);
}

/**
 * 管理者の付け外し。
 *
 * 自分自身は降格できない（全管理者が消える事故を防ぐ）。
 * 許可リスト経由の管理者はフラグを外しても権限が残る（環境変数が根拠なので）。
 */
export function setAdminFlag(
	actor: SessionUser,
	targetUserId: string,
	grant: boolean
): { ok: true } | { ok: false; error: string } {
	if (targetUserId === actor.id) {
		return { ok: false, error: '自分自身の権限は変更できません。' };
	}

	const exists = db().prepare('SELECT 1 AS hit FROM users WHERE id = ?').get(targetUserId);
	if (!exists) return { ok: false, error: '対象のユーザーが見つかりません。' };

	db()
		.prepare('UPDATE users SET is_admin = ? WHERE id = ?')
		.run(grant ? 1 : 0, targetUserId);
	return { ok: true };
}

const one = <T>(sql: string, ...params: unknown[]): T =>
	db().prepare(sql).get(...(params as never[])) as T;
const all = <T>(sql: string, ...params: unknown[]): T[] =>
	db().prepare(sql).all(...(params as never[])) as T[];

export interface AdminOverview {
	users: number;
	pro: number;
	withStripe: number;
	connections: { kind: string; n: number }[];
	settingsSaved: number;
	/** 到達率。ここが早期利用期間の終了判断（0006）の材料になる。 */
	funnel: AdminFunnel;
}

/**
 * 登録から「使える1枚が出せた」までの落ち方。
 *
 * 一番見たいのは connected と generated の差ではなく、**generated と withEvents の差**。
 * 「連携もしたし生成もしたのに何も出なかった」が最悪の離脱で、そこが厚いなら
 * 宣伝より先に精度か連携の説明を直すべきという判断になる。
 */
export type AdminFunnel = FunnelSnapshot;

export interface AdminUserRow {
	id: string;
	email: string | null;
	login: string | null;
	/** ログイン手段（カンマ区切り）。github,google のように入る。 */
	providers: string | null;
	plan: string;
	subscriptionStatus: string | null;
	kinds: string | null;
	isAdmin: number;
	createdAt: number;
}

export interface SourceRequestRow {
	id: string;
	body: string;
	connected: string;
	email: string | null;
	createdAt: number;
}

export function overview(): AdminOverview {
	return {
		users: one<{ n: number }>('SELECT COUNT(*) AS n FROM users').n,
		pro: one<{ n: number }>("SELECT COUNT(*) AS n FROM users WHERE plan = 'pro'").n,
		withStripe: one<{ n: number }>(
			'SELECT COUNT(*) AS n FROM users WHERE stripe_customer_id IS NOT NULL'
		).n,
		connections: all<{ kind: string; n: number }>(
			'SELECT kind, COUNT(*) AS n FROM source_credentials GROUP BY kind ORDER BY n DESC'
		),
		settingsSaved: one<{ n: number }>('SELECT COUNT(*) AS n FROM user_settings').n,
		funnel: funnel()
	};
}

export function funnel(): AdminFunnel {
	const count = (sql: string) => one<{ n: number }>(sql).n;
	return {
		users: count('SELECT COUNT(*) AS n FROM users'),
		connected: count('SELECT COUNT(DISTINCT user_id) AS n FROM source_credentials'),
		generated: count('SELECT COUNT(DISTINCT user_id) AS n FROM report_runs'),
		withEvents: count('SELECT COUNT(DISTINCT user_id) AS n FROM report_runs WHERE event_count > 0'),
		runs: count('SELECT COUNT(*) AS n FROM report_runs')
	};
}

/** 要望。何を繋いだ状態で書かれたかも一緒に見る。 */
export function sourceRequests(limit = 100): SourceRequestRow[] {
	return all<SourceRequestRow>(
		// ここも JOIN しない。1人が複数のログイン手段を持つと要望が2行に増える
		`SELECT r.id, r.body, r.connected, r.created_at AS createdAt,
		        (SELECT email FROM identities WHERE user_id = r.user_id AND email IS NOT NULL
		           ORDER BY created_at LIMIT 1) AS email
		 FROM source_requests r
		 ORDER BY r.created_at DESC
		 LIMIT ?`,
		limit
	);
}

/** 「壁を立てていたら何人が当たったか」。正式リリース時の境界を決めるためのデータ。 */
export function paywallByMonth(): { month: string; n: number; enforced: number }[] {
	return all(
		`SELECT requested_month AS month, COUNT(*) AS n, MAX(enforced) AS enforced
		 FROM paywall_hits GROUP BY requested_month ORDER BY requested_month DESC LIMIT 24`
	);
}

/** 推定パラメータの分布。既定値を見直すかの判断に使う（自動反映はしない / 0007）。 */
export function settingsDistribution(): { breakMinutes: number; perMsg: number; n: number }[] {
	return all(
		`SELECT break_minutes AS breakMinutes, per_msg_minutes AS perMsg, COUNT(*) AS n
		 FROM user_settings GROUP BY 1, 2 ORDER BY n DESC`
	);
}

/**
 * 直近のユーザー。
 *
 * **identities を JOIN しないこと。** ログイン手段が複数になった（0012）ので、
 * 1人が GitHub と Google の2行を持ちうる。JOIN すると同じ人が2行になり、
 * 一覧が水増しされるうえ、画面の {#each} のキーが衝突して**管理画面が描画に失敗する**。
 * 実際にそれで一度壊した。相関サブクエリで1人1行に潰す。
 */
export function recentUsers(limit = 50): AdminUserRow[] {
	return all<AdminUserRow>(
		`SELECT u.id,
		        (SELECT email FROM identities WHERE user_id = u.id AND email IS NOT NULL
		           ORDER BY created_at LIMIT 1) AS email,
		        (SELECT login FROM identities WHERE user_id = u.id AND login IS NOT NULL
		           ORDER BY created_at LIMIT 1) AS login,
		        (SELECT GROUP_CONCAT(provider) FROM identities WHERE user_id = u.id) AS providers,
		        u.plan, u.subscription_status AS subscriptionStatus,
		        (SELECT GROUP_CONCAT(kind) FROM source_credentials c WHERE c.user_id = u.id) AS kinds,
		        u.is_admin AS isAdmin, u.created_at AS createdAt
		 FROM users u
		 ORDER BY u.created_at DESC
		 LIMIT ?`,
		limit
	);
}

/**
 * 要望を消す。**対応したものを手で消していく**使い方（残っている＝未対応、という状態にする）。
 *
 * 論理削除にしていないのは、「未対応の一覧」以外に使い道が無いから。
 * 何がどれだけ要望されたかを後から振り返りたくなったら、消す前に別の場所へ書き写す。
 */
export function deleteSourceRequest(id: string): boolean {
	return db().prepare('DELETE FROM source_requests WHERE id = ?').run(id).changes > 0;
}
