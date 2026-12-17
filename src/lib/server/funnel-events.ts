import { db, nowSec } from './db';
import type { ActivityItem } from '#lib/worklog/digest.js';

/**
 * 到達率のイベント記録。
 *
 * 広告からの登録者が「連携せずに離脱」したとき、連携画面すら見ていないのか、
 * 試して失敗したのかが分からなかった。対処が全く違う（前者は導線、後者は手順）ので、
 * 連携まわりの通過点だけを記録し、朝のダイジェストで段別に見る。
 *
 * ## 第三者の計測ツールは使わない
 *
 * セッション録画や行動解析の SaaS を入れると、CSP を開け、ポリシーを書き換え、
 * 「本文を取らない・監視しない」という製品の姿勢と矛盾する。知りたいことは
 * サーバーが既に見ているリクエストだけで足りるので、自前の1テーブルで受ける。
 *
 * **入力値は記録しない。** 持つのは「誰が・どの通過点を・どのソースで」だけ。
 *
 * ## 記録する場所に注意する
 *
 * `connect_view` は最初 `/connect` の load に置いていたが、`app.html` の
 * `data-sveltekit-preload-data="hover"` のせいで、ヘッダーのリンクに**マウスを乗せただけ**で
 * 記録されていた（9秒で3件など、明らかに人の閲覧ではない行が残っている）。
 * **通過点は load ではなく、その画面が実際に描画されたときに記録する。**
 * 2026-09-09 以前の connect_view はこの汚染を含む。
 */

export type FunnelEventKind =
	| 'connect_view'
	| 'connect_attempt'
	| 'connect_success'
	| 'connect_error';

/** detail はソース種別（slack, github, ...）だけを入れる。メッセージや入力値は入れない。 */
export function recordFunnelEvent(userId: string, event: FunnelEventKind, detail = ''): void {
	try {
		db()
			.prepare('INSERT INTO funnel_events (user_id, event, detail, created_at) VALUES (?, ?, ?, ?)')
			.run(userId, event, detail, nowSec());
	} catch (e) {
		// 計測の失敗で本来の操作（接続など）を巻き込まない
		console.error('[funnel] 記録に失敗:', e);
	}
}

/**
 * 直近のイベントを段別に集計する。人数はイベント単位の重複なし
 * （同じ人が連携画面を3回開いても1人）。ソース別の内訳も重複なしで持つ。
 */
export function recentActivity(sinceSec: number): ActivityItem[] {
	const totals = db()
		.prepare(
			`SELECT event, COUNT(DISTINCT user_id) AS users
			 FROM funnel_events WHERE created_at > ? GROUP BY event`
		)
		.all(sinceSec) as { event: string; users: number }[];

	const details = db()
		.prepare(
			`SELECT event, detail, COUNT(DISTINCT user_id) AS users
			 FROM funnel_events WHERE created_at > ? AND detail != '' GROUP BY event, detail`
		)
		.all(sinceSec) as { event: string; detail: string; users: number }[];

	return totals.map((t) => ({
		event: t.event,
		users: t.users,
		details: details
			.filter((d) => d.event === t.event)
			.map((d) => ({ detail: d.detail, users: d.users }))
	}));
}
