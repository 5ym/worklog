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
 * OpenProject の活動(work package のコメント/更新)を活動イベントとして取り込む。
 * API キーはユーザー個人に紐づく(アカウントページで発行)ので管理者の承認は要らない。
 *
 * API v3 にユーザー横断のグローバルな活動一覧が無いため、
 *   1. 対象月周辺に author/assignee として関わった work package を ID 収集
 *   2. 各 work package の活動一覧から本人の活動のみ抽出
 * の2段階で取る。自分が author/assignee でない他人の WP へのコメントは対象外。
 */

export interface OpenProjectMeta {
	baseUrl: string;
	userId: number;
	userName: string;
	projects: string[];
}

export { normalizeBaseUrl };

/** work package ごとの活動取得を同時に投げる数。 */
const CONCURRENCY = 5;

/** 1つのコレクションで読むページ数の上限。壊れた相手でも必ず止まるようにするための保険。 */
const MAX_PAGES = 20;

interface OpCollection {
	_embedded?: { elements?: unknown[] };
	total?: number;
	count?: number;
}

/**
 * OpenProject のコレクションを読み進める。
 *
 * **「返ってきた件数が pageSize 未満なら最後のページ」で判定してはいけない。**
 * 活動（`/work_packages/{id}/activities`）は **pageSize と offset を無視して全件返す**。
 * 118件ある work package では毎回118件が返り、`118 < 100` が永遠に成立しないので、
 * 同じページを取り続けて**生成が終わらなくなる**（本番で実際に起きた。
 * 稼働表が返らず、その裏でこちらのインスタンスを叩き続けていた）。
 *
 * 代わりに `total` と読み終えた件数を突き合わせる。上限も別に持つ。
 */
async function collect(
	apiKey: string,
	url: (offset: number) => string
): Promise<Record<string, unknown>[]> {
	const out: Record<string, unknown>[] = [];

	for (let offset = 1; offset <= MAX_PAGES; offset++) {
		const r = (await opCall(url(offset), apiKey)) as OpCollection;
		const elements = (r._embedded?.elements ?? []) as Record<string, unknown>[];
		out.push(...elements);

		if (elements.length === 0) break;
		const total = typeof r.total === 'number' ? r.total : out.length;
		if (out.length >= total) break;
	}

	return out;
}

/**
 * 1回の生成で見る work package の上限。
 * 担当者になっているだけで自分は触っていないものも一覧に入るので、
 * 活動の多いインスタンスでは件数が伸びる。**Cloudflare は100秒で切る**ので頭を止める。
 */
const MAX_PACKAGES = 300;

async function opCall(url: string, apiKey: string): Promise<Record<string, unknown>> {
	const auth = Buffer.from(`apikey:${apiKey}`).toString('base64');
	const res = await fetchWithRetry(
		url,
		{ headers: { Authorization: `Basic ${auth}`, Accept: 'application/json' } },
		{ source: 'openproject', fallbackWaitSec: 5 }
	);

	await ensureOk(
		res,
		'openproject',
		'OpenProject API',
		'OpenProject の API キーが無効です。URL と API キーを確認してください。',
		[401, 403]
	);
	return res.json() as Promise<Record<string, unknown>>;
}

export async function connectOpenProject(
	userId: string,
	input: { url: string; apiKey: string; projects: string }
): Promise<OpenProjectMeta> {
	const baseUrl = normalizeBaseUrl(input.url);
	const apiKey = input.apiKey.trim();
	if (!baseUrl) throw new SourceError('openproject', 'インスタンスの URL を入力してください。');
	if (!apiKey) throw new SourceError('openproject', 'API キーを入力してください。');

	const me = (await opCall(`${baseUrl}/api/v3/users/me`, apiKey)) as { id?: number; name?: string };
	if (typeof me.id !== 'number') {
		throw new SourceError('openproject', 'OpenProject のユーザー情報を取得できませんでした。');
	}

	const meta: OpenProjectMeta = {
		baseUrl,
		userId: me.id,
		userName: me.name ?? '',
		projects: splitList(input.projects)
	};
	// インスタンス単位で同一性を見る
	saveCredential(userId, 'openproject', baseUrl, apiKey, meta);
	return meta;
}

export function listOpenProjectConnections(userId: string) {
	return listCredentialMeta<OpenProjectMeta>(userId, 'openproject');
}

interface OpActivity {
	createdAt?: string;
	_links?: { user?: { href?: string } };
}

export async function fetchOpenProjectTimestamps(
	userId: string,
	range: DateRange,
	allowed?: Set<string>
): Promise<SourceEvent[]> {
	const results = await forEachConnection<OpenProjectMeta, SourceEvent[]>(
		userId,
		'openproject',
		(cred) => fetchOne(cred, range),
		allowed
	);
	return results.flat().sort(byTs);
}

async function fetchOne(
	cred: StoredCredential<OpenProjectMeta>,
	range: DateRange
): Promise<SourceEvent[]> {
	const { baseUrl, userId: opUserId, projects } = cred.meta;
	const apiKey = cred.secret;
	const { start, end } = range;
	const afterIso = `${addDays(start, -2)}T00:00:00Z`;
	const beforeIso = `${addDays(end, 2)}T00:00:00Z`;

	const projectScope = projects.length
		? [{ project: { operator: '=', values: projects } }]
		: [];

	// 件名とプロジェクト名も控える。**コメント本文は取らない** — 件名は本人が付けた作業の見出し。
	const packages = new Map<number, { subject?: string; project?: string }>();
	for (const role of ['author', 'assignee'] as const) {
		const filters = [
			{ [role]: { operator: '=', values: [String(opUserId)] } },
			{ updatedAt: { operator: '<>d', values: [afterIso, beforeIso] } },
			...projectScope
		];
		type Wp = { id?: number; subject?: string; _links?: { project?: { title?: string } } };
		const elements = (await collect(
			apiKey,
			(offset) =>
				`${baseUrl}/api/v3/work_packages?filters=${encodeURIComponent(JSON.stringify(filters))}` +
				`&pageSize=100&offset=${offset}`
		)) as Wp[];

		for (const wp of elements) {
			if (typeof wp.id !== 'number' || packages.size >= MAX_PACKAGES) continue;
			packages.set(wp.id, {
				subject: cleanLabel(wp.subject),
				project: cleanLabel(wp._links?.project?.title)
			});
		}
	}

	const afterMs = Date.parse(afterIso);
	const beforeMs = Date.parse(beforeIso);
	const events: SourceEvent[] = [];

	// 一覧は期間で絞れるが、活動（誰がいつ書いたか）は work package ごとにしか引けない。
	// 直列だと件数×往復時間がそのまま生成時間になるので、同時に投げる。
	const batches = await mapLimit([...packages], CONCURRENCY, async ([wpId, info]) => {
		const out: SourceEvent[] = [];
		const elements = (await collect(
			apiKey,
			(offset) => `${baseUrl}/api/v3/work_packages/${wpId}/activities?pageSize=100&offset=${offset}`
		)) as OpActivity[];

		for (const a of elements) {
			const m = a._links?.user?.href?.match(/\/users\/(\d+)/);
			if (!m || Number(m[1]) !== opUserId || !a.createdAt) continue;
			const ms = Date.parse(a.createdAt);
			if (!Number.isFinite(ms) || ms < afterMs || ms > beforeMs) continue;
			out.push({
				ts: Math.floor(ms / 1000),
				label: [`#${wpId}`, info.subject].filter(Boolean).join(' '),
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
