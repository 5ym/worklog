import { db, nowSec } from './db';
import { randomId } from './crypto';
import type { SourceKind } from '#lib/worklog/entitlement.js';

/**
 * 稼働表を生成した記録。
 *
 * **稼働表そのものは保存しない**（[0002](../../../docs/decisions/0002-activity-sources.md)、
 * プライバシーポリシー）。ここに残すのは「いつ・誰が・どの月を・どのソースで生成したか」と
 * 「取得できた活動の件数」だけで、開始・終了・実働などの結果は一切持たない。
 *
 * 件数だけは持つ。**「生成できた人」と「生成したが空だった人」の区別**が、
 * フェーズ1で一番知りたい差だから（連携はしたのに何も出なかった、が最悪の離脱）。
 */
export interface ReportRun {
	userId: string;
	month: string;
	sources: SourceKind[];
	connections: number;
	eventCount: number;
}

export function recordReportRun(run: ReportRun): void {
	db()
		.prepare(
			`INSERT INTO report_runs (id, user_id, month, sources, connections, event_count, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?)`
		)
		.run(
			randomId(),
			run.userId,
			run.month,
			[...run.sources].sort().join(','),
			run.connections,
			run.eventCount,
			nowSec()
		);
}
