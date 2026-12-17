import { db, nowSec } from './db';
import { randomId } from './crypto';
import { ENFORCE_PLAN_LIMITS } from './env';
import {
	checkMonthAccess as checkMonthAccessRule,
	freeMonthFloor as freeMonthFloorRule,
	connectionLimit,
	usableConnectionIds,
	DEFAULT_TZ,
	type MonthAccess,
	type Plan,
	type SourceKind
} from '#lib/worklog/entitlement.js';

/**
 * プラン判定の環境への接続。ルール自体は #lib/worklog/entitlement.ts にある(純粋・テスト済み)。
 * ここは DB と環境変数を読んでルールに渡すだけ。
 */

export { FREE_MONTH_WINDOW, FREE_CONNECTION_LIMIT } from '#lib/worklog/entitlement.js';
export type { Plan, MonthAccess, SourceKind };

export function getPlan(userId: string): Plan {
	const row = db().prepare('SELECT plan FROM users WHERE id = ?').get(userId) as
		| { plan: string }
		| null;
	return row?.plan === 'pro' ? 'pro' : 'free';
}

/** Free で遡れる一番古い月。 */
export function freeMonthFloor(now = new Date(), tz = DEFAULT_TZ): string {
	return freeMonthFloorRule(now, tz);
}

export function checkMonthAccess(
	plan: Plan,
	month: string,
	now = new Date(),
	tz = DEFAULT_TZ
): MonthAccess {
	return checkMonthAccessRule({ plan, month, now, tz, enforce: ENFORCE_PLAN_LIMITS });
}

/** そのユーザーが持てる連携の上限。Pro と早期利用期間は Infinity。 */
export function connectionLimitFor(plan: Plan): number {
	return connectionLimit(plan, ENFORCE_PLAN_LIMITS);
}

/** いま持っている連携の総数（ソース種別を問わない）。 */
export function connectionCount(userId: string): number {
	const row = db()
		.prepare('SELECT COUNT(*) AS n FROM source_credentials WHERE user_id = ?')
		.get(userId) as { n: number };
	return row.n;
}

/** これ以上connectionを追加できるか。 */
export function canAddConnection(userId: string, plan: Plan): boolean {
	return connectionCount(userId) < connectionLimitFor(plan);
}

/**
 * 集計に使ってよい連携の ID。上限を超えている分は落とす（古いものを残す）。
 * 連携そのものは消さないので、Pro にすればそのまま全部戻る。
 */
export function usableConnections(userId: string, plan: Plan): Set<string> {
	const rows = db()
		.prepare('SELECT id, created_at FROM source_credentials WHERE user_id = ?')
		.all(userId) as { id: string; created_at: number }[];
	return usableConnectionIds(
		plan,
		ENFORCE_PLAN_LIMITS,
		rows.map((r) => ({ id: r.id, createdAt: r.created_at }))
	);
}

/** 早期利用期間中（制限を適用しない）かどうか。画面の文言を切り替えるのに使う。 */
export const EARLY_ACCESS = !ENFORCE_PLAN_LIMITS;

/**
 * 本来ロックされていた月の記録を残す。「どれだけ遡りたいか」はフェーズ1で最も知りたい
 * 需要データなので、paywall を壁としてだけでなく計測装置としても使う。
 *
 * 早期利用期間（制限なし）でも記録する。実際にブロックしたかは enforced で区別する。
 */
export function recordPaywallHit(userId: string, requestedMonth: string): void {
	db()
		.prepare(
			'INSERT INTO paywall_hits (id, user_id, requested_month, enforced, created_at) VALUES (?, ?, ?, ?, ?)'
		)
		.run(randomId(), userId, requestedMonth, ENFORCE_PLAN_LIMITS ? 1 : 0, nowSec());
}
