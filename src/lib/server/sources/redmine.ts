import { addDays, type DateRange } from '#lib/worklog/dates.js';
import { mapLimit } from '#lib/worklog/pool.js';
import { normalizeBaseUrl, splitList } from '#lib/worklog/normalize.js';
import {
	forEachConnection,
	listCredentialMeta,
	saveCredential,
	type StoredCredential
} from '../credentials';
import { byTs, cleanLabel, type SourceEvent } from './event';
import { ensureOk, fetchWithRetry, SourceError } from '../http';

/**
 * Redmine の活動を取り込む。API キーはユーザー個人に紐づく（個人設定で表示）。
 *
 * OpenProject と同じく、ユーザー横断の活動一覧 API が無いので2段階で取る。
 *   1. 対象月周辺に更新された、自分が author / assignee のチケットを収集
 *   2. 各チケットの journals（更新履歴）から自分の操作だけ抽出
 * 他人のチケットへのコメントは対象外になる。
 */

export interface RedmineMeta {
	baseUrl: string;
	userId: number;
	userName: string;
	projects: string[];
}

/** チケットごとの更新履歴を同時に引く数。 */
const CONCURRENCY = 5;

async function redmineCall(url: string, apiKey: string): Promise<Record<string, unknown>> {
	const res = await fetchWithRetry(
		url,
		{ headers: { 'X-Redmine-API-Key': apiKey, Accept: 'application/json' } },
		{ source: 'redmine' }
	);
	await ensureOk(
		res,
		'redmine',
		'Redmine API',
		'Redmine の API キーが無効です。URL と API キーを確認してください。',
		[401, 403]
	);
	return res.json() as Promise<Record<string, unknown>>;
}

export async function connectRedmine(
	userId: string,
	input: { url: string; apiKey: string; projects: string }
): Promise<RedmineMeta> {
	const baseUrl = normalizeBaseUrl(input.url);
	const apiKey = input.apiKey.trim();
	if (!baseUrl) throw new SourceError('redmine', 'インスタンスの URL を入力してください。');
	if (!apiKey) throw new SourceError('redmine', 'API キーを入力してください。');

	const r = (await redmineCall(`${baseUrl}/users/current.json`, apiKey)) as {
		user?: { id?: number; login?: string; firstname?: string; lastname?: string };
	};
	const me = r.user;
	if (typeof me?.id !== 'number') {
		throw new SourceError('redmine', 'Redmine のユーザー情報を取得できませんでした。');
	}

	const meta: RedmineMeta = {
		baseUrl,
		userId: me.id,
		userName: [me.lastname, me.firstname].filter(Boolean).join(' ') || (me.login ?? ''),
		projects: splitList(input.projects)
	};
	// インスタンス単位で同一性を見る
	saveCredential(userId, 'redmine', baseUrl, apiKey, meta);
	return meta;
}

export function listRedmineConnections(userId: string) {
	return listCredentialMeta<RedmineMeta>(userId, 'redmine');
}

interface Journal {
	created_on?: string;
	user?: { id?: number };
}

export async function fetchRedmineTimestamps(
	userId: string,
	range: DateRange,
	allowed?: Set<string>
): Promise<SourceEvent[]> {
	const results = await forEachConnection<RedmineMeta, SourceEvent[]>(userId, 'redmine', (cred) =>
		fetchOne(cred, range), allowed
	);
	return results.flat().sort(byTs);
}

async function fetchOne(cred: StoredCredential<RedmineMeta>, period: DateRange): Promise<SourceEvent[]> {
	const { baseUrl, userId: redmineUserId, projects } = cred.meta;
	const apiKey = cred.secret;
	const { start, end } = period;
	const after = addDays(start, -2);
	const before = addDays(end, 2);

	// Redmine の範囲指定は updated_on=><from|to>
	const range = encodeURIComponent(`><${after}|${before}`);
	const projectScope = projects.length ? `&project_id=${encodeURIComponent(projects.join('|'))}` : '';

	// 件名とプロジェクト名も控える。**コメント本文は取らない** — 件名は本人が付けた作業の見出し。
	const issues = new Map<number, { subject?: string; project?: string }>();
	for (const role of ['author_id', 'assigned_to_id'] as const) {
		for (let offset = 0; ; offset += 100) {
			const url =
				`${baseUrl}/issues.json?status_id=*&${role}=me&updated_on=${range}` +
				`${projectScope}&limit=100&offset=${offset}`;
			const r = await redmineCall(url, apiKey);
			const page = (r.issues ?? []) as {
				id?: number;
				subject?: string;
				project?: { name?: string };
			}[];
			for (const i of page) {
				if (typeof i.id !== 'number') continue;
				issues.set(i.id, { subject: cleanLabel(i.subject), project: cleanLabel(i.project?.name) });
			}
			if (page.length < 100) break;
		}
	}

	const afterMs = Date.parse(`${after}T00:00:00Z`);
	const beforeMs = Date.parse(`${before}T23:59:59Z`);
	const events: SourceEvent[] = [];

	// 一覧は期間で絞れるが、更新履歴（journals）はチケットごとにしか引けない。
	// 直列だと件数×往復時間がそのまま生成時間になるので、同時に投げる。
	const batches = await mapLimit([...issues], CONCURRENCY, async ([id, info]) => {
		const r = await redmineCall(`${baseUrl}/issues/${id}.json?include=journals`, apiKey);
		const journals = ((r.issue as { journals?: Journal[] } | undefined)?.journals ?? []) as Journal[];
		const out: SourceEvent[] = [];
		for (const j of journals) {
			if (j.user?.id !== redmineUserId || !j.created_on) continue;
			const ms = Date.parse(j.created_on);
			if (!Number.isFinite(ms) || ms < afterMs || ms > beforeMs) continue;
			out.push({
				ts: Math.floor(ms / 1000),
				label: [`#${id}`, info.subject].filter(Boolean).join(' '),
				// 課題が作業の単位。プロジェクト名は粗すぎて「その日なにをしたか」にならない
				group: info.subject ?? info.project
			});
		}
		return out;
	});
	for (const b of batches) events.push(...b);

	events.sort(byTs);
	return events;
}
