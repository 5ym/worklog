import { addDays, type DateRange } from '#lib/worklog/dates.js';
import { normalizeBaseUrl } from '#lib/worklog/normalize.js';
import {
	forEachConnection,
	listCredentialMeta,
	saveCredential,
	type StoredCredential
} from '../credentials';
import { byTs, cleanLabel, type SourceEvent } from './event';
import { ensureOk, fetchWithRetry, SourceError } from '../http';

/**
 * GitLab の活動イベントを取り込む。
 *
 * GitHub と違い Events API が本人の活動を日付範囲つきで直接返すので、
 * コミット検索より素直に取れる（プッシュ・コメント・MR などが含まれる）。
 * 自ホスト運用が多いのでインスタンス URL をユーザーに入力してもらう。
 */

export interface GitlabMeta {
	baseUrl: string;
	username: string;
}

async function gitlabCall(url: string, token: string): Promise<unknown> {
	const res = await fetchWithRetry(url, { headers: { 'PRIVATE-TOKEN': token } }, { source: 'gitlab' });
	await ensureOk(
		res,
		'gitlab',
		'GitLab API',
		'GitLab のトークンが無効です。read_user スコープのアクセストークンを貼り直してください。',
		[401, 403]
	);
	return res.json();
}

export async function connectGitlab(
	userId: string,
	input: { url: string; token: string }
): Promise<GitlabMeta> {
	const baseUrl = normalizeBaseUrl(input.url) || 'https://gitlab.com';
	const token = input.token.trim();
	if (!token) throw new SourceError('gitlab', 'アクセストークンを入力してください。');

	const me = (await gitlabCall(`${baseUrl}/api/v4/user`, token)) as { username?: string };
	if (!me.username) throw new SourceError('gitlab', 'GitLab のユーザー情報を取得できませんでした。');

	const meta: GitlabMeta = { baseUrl, username: me.username };
	// インスタンス単位で同一性を見る（自ホストと gitlab.com の併用がありうる）
	saveCredential(userId, 'gitlab', baseUrl, token, meta);
	return meta;
}

export function listGitlabConnections(userId: string) {
	return listCredentialMeta<GitlabMeta>(userId, 'gitlab');
}

export async function fetchGitlabTimestamps(
	userId: string,
	range: DateRange,
	allowed?: Set<string>
): Promise<SourceEvent[]> {
	const results = await forEachConnection<GitlabMeta, SourceEvent[]>(userId, 'gitlab', (cred) =>
		fetchOne(cred, range), allowed
	);
	return results.flat().sort(byTs);
}

/** 名前を引くプロジェクト数の上限。1つにつき1リクエスト増えるので青天井にはできない。 */
const MAX_PROJECTS = 30;

async function fetchOne(cred: StoredCredential<GitlabMeta>, range: DateRange): Promise<SourceEvent[]> {
	const { start, end } = range;
	// after / before は排他的な境界なので、いつもの前後2日よりさらに1日ずつ広げる
	const after = addDays(start, -3);
	const before = addDays(end, 3);

	const events: SourceEvent[] = [];
	for (let page = 1; page <= 20; page++) {
		const url =
			`${cred.meta.baseUrl}/api/v4/events?after=${after}&before=${before}` +
			`&per_page=100&page=${page}`;
		const items = (await gitlabCall(url, cred.secret)) as {
			created_at?: string;
			target_title?: string;
			project_id?: number;
			push_data?: { commit_title?: string };
		}[];
		for (const it of items) {
			const ms = it.created_at ? Date.parse(it.created_at) : NaN;
			if (!Number.isFinite(ms)) continue;
			// issue/MR のタイトル、または push のコミットタイトル。どちらも本人が書いた見出し。
			const label = cleanLabel(it.target_title) ?? cleanLabel(it.push_data?.commit_title);
			events.push({ ts: Math.floor(ms / 1000), label, group: String(it.project_id ?? '') });
		}
		if (items.length < 100) break;
	}

	await nameProjects(cred, events);
	events.sort(byTs);
	return events;
}

/**
 * イベントは project_id しか持たないので、出てきたプロジェクトだけ名前を引く。
 *
 * 案件の単位＝プロジェクト名なので、ID のままでは稼働表の材料にならない。
 * 名前が引けなかったものは group を落とす（ID を表に出しても意味がない）。
 *
 * **プロジェクトの取得は read_user では読めない（read_api が要る）。**
 * 稼働表そのものは /events だけで作れて、こちらは作業の材料が増えるだけなので、
 * 失敗しても集計は続ける。1回失敗したら以降も同じ結果なので、そこで打ち切る
 * （30回連続で 403 を投げても意味がない）。
 */
async function nameProjects(cred: StoredCredential<GitlabMeta>, events: SourceEvent[]) {
	const ids = [...new Set(events.map((e) => e.group).filter(Boolean))].slice(0, MAX_PROJECTS);
	const names = new Map<string, string | undefined>();

	for (const id of ids) {
		try {
			const p = (await gitlabCall(`${cred.meta.baseUrl}/api/v4/projects/${id}`, cred.secret)) as {
				path?: string;
				name?: string;
			};
			names.set(id!, cleanLabel(p.name ?? p.path));
		} catch {
			// read_api が無いとここで必ず失敗する。以降も同じなので打ち切る。
			break;
		}
	}

	for (const e of events) e.group = e.group ? names.get(e.group) : undefined;
}
