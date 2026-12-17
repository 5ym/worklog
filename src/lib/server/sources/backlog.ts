import * as env from '$app/env/private';
import { addDays, type DateRange } from '#lib/worklog/dates.js';
import { normalizeBacklogSpace } from '#lib/worklog/normalize.js';
import {
	forEachConnection,
	listCredentialMeta,
	saveCredential,
	type StoredCredential
} from '../credentials';
import { byTs, cleanLabel, type SourceEvent } from './event';
import { ensureOk, fetchWithRetry, rateLimited, SourceError } from '../http';

/**
 * Backlog の行動履歴(課題コメント/更新/Wiki など)を活動イベントとして取り込む。
 * API キーはユーザー個人に紐づくので、管理者の承認は要らない。
 */

export interface BacklogMeta {
	space: string;
	userId: number;
	userName: string;
}

export { normalizeBacklogSpace };

/** スペースから API のベース URL を組む。E2E ではスタブへ向ける。 */
const apiBase = (space: string) => env.BACKLOG_API_BASE || `https://${space}`;

async function backlogCall(url: string): Promise<unknown> {
	const res = await fetchWithRetry(
		url,
		{},
		{ source: 'backlog', isRateLimited: rateLimited.statusOrRemaining }
	);

	await ensureOk(
		res,
		'backlog',
		'Backlog API',
		'Backlog の API キーが無効です。スペースと API キーを確認してください。'
	);
	return res.json();
}

export async function connectBacklog(
	userId: string,
	input: { space: string; apiKey: string }
): Promise<BacklogMeta> {
	const space = normalizeBacklogSpace(input.space);
	const apiKey = input.apiKey.trim();
	if (!space) throw new SourceError('backlog', 'スペース(例: example.backlog.com)を入力してください。');
	if (!apiKey) throw new SourceError('backlog', 'API キーを入力してください。');

	const me = (await backlogCall(
		`${apiBase(space)}/api/v2/users/myself?apiKey=${encodeURIComponent(apiKey)}`
	)) as { id?: number; name?: string };
	if (typeof me.id !== 'number') {
		throw new SourceError('backlog', 'Backlog のユーザー情報を取得できませんでした。');
	}

	const meta: BacklogMeta = { space, userId: me.id, userName: me.name ?? '' };
	// スペース単位で同一性を見る
	saveCredential(userId, 'backlog', space, apiKey, meta);
	return meta;
}

export function listBacklogConnections(userId: string) {
	return listCredentialMeta<BacklogMeta>(userId, 'backlog');
}

interface BacklogActivity {
	id?: number;
	created?: string;
	// 件名・課題番号・プロジェクト名だけを見出しに使う。**コメント本文は取らない。**
	content?: { summary?: string; key_id?: number };
	project?: { name?: string; projectKey?: string };
}

/** 行動履歴を maxId ページングで対象月まで遡って取得する。 */
export async function fetchBacklogTimestamps(
	userId: string,
	range: DateRange,
	allowed?: Set<string>
): Promise<SourceEvent[]> {
	const results = await forEachConnection<BacklogMeta, SourceEvent[]>(userId, 'backlog', (cred) =>
		fetchOne(cred, range), allowed
	);
	return results.flat().sort(byTs);
}

async function fetchOne(cred: StoredCredential<BacklogMeta>, range: DateRange): Promise<SourceEvent[]> {
	const { space, userId: backlogUserId } = cred.meta;
	const { start, end } = range;
	const afterMs = Date.parse(addDays(start, -2) + 'T00:00:00Z');
	const beforeMs = Date.parse(addDays(end, 2) + 'T00:00:00Z');

	const events: SourceEvent[] = [];
	let maxId: number | undefined;

	for (;;) {
		const params = new URLSearchParams({ apiKey: cred.secret, count: '100', order: 'desc' });
		if (maxId !== undefined) params.set('maxId', String(maxId - 1));
		const activities = (await backlogCall(
			`${apiBase(space)}/api/v2/users/${backlogUserId}/activities?${params}`
		)) as BacklogActivity[];
		if (activities.length === 0) break;

		let sawOlderThanRange = false;
		for (const a of activities) {
			if (!a.created || a.id === undefined) continue;
			const ms = Date.parse(a.created);
			if (!Number.isFinite(ms)) continue;
			if (ms < afterMs) {
				sawOlderThanRange = true;
				continue;
			}
			if (ms > beforeMs) continue;
			// **課題を作業の単位にする。** プロジェクト名だけでは「その日なにをしたか」に
			// ならない。プロジェクトは稼働表の別の欄（業務項目）に入ることが多い。
			const summary = cleanLabel(a.content?.summary);
			const key =
				a.project?.projectKey && a.content?.key_id !== undefined
					? `${a.project.projectKey}-${a.content.key_id}`
					: undefined;
			events.push({
				ts: Math.floor(ms / 1000),
				label: [key, summary].filter(Boolean).join(' ') || undefined,
				group: summary ?? cleanLabel(a.project?.name ?? a.project?.projectKey)
			});
		}

		maxId = activities[activities.length - 1].id;
		if (sawOlderThanRange || activities.length < 100 || maxId === undefined) break;
	}

	events.sort(byTs);
	return events;
}
