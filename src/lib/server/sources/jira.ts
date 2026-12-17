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
import {
	CLOUD_API_BASE,
	refreshTokens,
	type JiraSite,
	type JiraTokens
} from '../jira-oauth';

/**
 * Jira の活動を取り込む。
 *
 * 認証は本人の API トークン（<https://id.atlassian.com/manage-profile/security/api-tokens>）。
 * 個人に紐づくので管理者の承認は要らない。Basic 認証なのでメールアドレスとセットで使う。
 *
 * Redmine / OpenProject と同じく、ユーザー横断の活動一覧 API が無いので2段階で取る。
 *   1. 対象月周辺に更新された、自分が assignee / reporter の課題を JQL で収集
 *   2. 各課題の changelog（変更履歴）から自分の操作だけ抽出
 * 他人の課題へのコメントは対象外になる（Redmine と同じ制約）。
 *
 * **changelog を使ってコメント API を使わないのは意図的。** changelog は
 * 「いつ・誰が・どのフィールドを変えたか」だけで本文を含まない。コメント API を叩くと
 * 使わない本文まで受け取ることになる（docs/decisions/0002 の線引き）。
 */

/**
 * 接続に保存する情報。
 *
 * **個人を識別する値は保存しない。** accountId（誰の操作かの判別に要る）は
 * 生成のたびに /myself で取り直す。表示名も本人の名前ではなくサイト名だけを持つ。
 * 生成1回につき API 1回増えるだけで、保存する個人データをゼロにできる。
 * Atlassian の「個人データを保存するか」の宣言を No にできることにも意味がある。
 */
export interface JiraMeta {
	/**
	 * 認証方式。
	 *   oauth … Jira Cloud。secret にはリフレッシュトークンが入る（ローテーションするので毎回更新する）
	 *   token … Data Center / Server、または OAuth を使わない場合。secret は "メール:APIトークン"
	 */
	auth?: 'oauth' | 'token';
	/** サイトの URL（表示用。oauth でも API は cloudId 経由で叩く） */
	baseUrl: string;
	/** サイトの名前（組織の名前であって個人名ではない）。 */
	siteName?: string;
	/** OAuth のときの Jira Cloud サイト ID。 */
	cloudId?: string;
	/** プロジェクトキーでの絞り込み（任意） */
	projects: string[];
}

/** secret には "メールアドレス:APIトークン" を入れる。メールに : は入らないので先頭で割れる。 */
const splitSecret = (secret: string): { email: string; token: string } => {
	const i = secret.indexOf(':');
	return i < 0
		? { email: '', token: secret }
		: { email: secret.slice(0, i), token: secret.slice(i + 1) };
};

/** 認証方式の違いを「API のベース URL」と「Authorization ヘッダ」の2つに畳む。 */
interface JiraAccess {
	apiBase: string;
	authorization: string;
}

const basicAuth = (secret: string): string => {
	const { email, token } = splitSecret(secret);
	return `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}`;
};

async function jiraCall(
	access: JiraAccess,
	path: string,
	init: RequestInit = {}
): Promise<Record<string, unknown>> {
	const res = await fetchWithRetry(
		`${access.apiBase}${path}`,
		{
			...init,
			headers: {
				Authorization: access.authorization,
				Accept: 'application/json',
				...init.headers
			}
		},
		{ source: 'jira' }
	);
	await ensureOk(
		res,
		'jira',
		'Jira API',
		'Jira の認証に失敗しました。連携し直してください。',
		[401, 403]
	);
	return res.json() as Promise<Record<string, unknown>>;
}

/**
 * 接続から API アクセスの手段を作る。
 *
 * OAuth の場合はここでアクセストークンを取り直す（有効期限1時間なので毎回）。
 * **リフレッシュトークンはローテーションする**ので、新しいものを必ず保存し直す。
 * 保存に失敗すると次回から繋がらなくなるため、API を叩く前に保存する。
 */
async function accessFor(
	userId: string,
	cred: StoredCredential<JiraMeta>
): Promise<JiraAccess> {
	if (cred.meta.auth !== 'oauth') {
		return { apiBase: `${cred.meta.baseUrl}/rest/api/3`, authorization: basicAuth(cred.secret) };
	}

	const tokens = await refreshTokens(cred.secret);
	saveCredential(userId, 'jira', cred.externalKey, tokens.refreshToken, cred.meta);

	return {
		apiBase: `${CLOUD_API_BASE}/ex/jira/${cred.meta.cloudId}/rest/api/3`,
		authorization: `Bearer ${tokens.accessToken}`
	};
}

export interface JiraInput {
	url: string;
	email: string;
	apiToken: string;
	projects: string;
}

export async function connectJira(userId: string, input: JiraInput): Promise<JiraMeta> {
	const baseUrl = normalizeBaseUrl(input.url);
	const email = input.email.trim();
	const apiToken = input.apiToken.trim();

	if (!baseUrl) throw new SourceError('jira', 'サイトの URL を入力してください。');
	if (!email) throw new SourceError('jira', 'Atlassian アカウントのメールアドレスを入力してください。');
	if (!apiToken) throw new SourceError('jira', 'API トークンを入力してください。');

	const secret = `${email}:${apiToken}`;
	const access: JiraAccess = {
		apiBase: `${baseUrl}/rest/api/3`,
		authorization: basicAuth(secret)
	};
	// 疎通確認だけ。accountId は保存せず、生成のたびに取り直す。
	const me = (await jiraCall(access, '/myself')) as { accountId?: string };
	if (!me.accountId) {
		throw new SourceError('jira', 'Jira のユーザー情報を取得できませんでした。');
	}

	const meta: JiraMeta = {
		auth: 'token',
		baseUrl,
		projects: splitList(input.projects)
	};
	// サイト単位で同一性を見る
	saveCredential(userId, 'jira', baseUrl, secret, meta);
	return meta;
}

/**
 * OAuth の認可から接続を作る。サイトごとに1接続にする。
 *
 * Resource-level のアプリなので accessible-resources は認可されたサイト1件を返すのが通常。
 * 複数返っても素直にサイトごとの接続にする（サイトごとに認可し直せば増える）。
 * 既にある接続は projects の設定を引き継ぐ（繋ぎ直しで絞り込みが消えると分かりにくい）。
 */
export async function connectJiraOAuth(
	userId: string,
	tokens: JiraTokens,
	sites: JiraSite[]
): Promise<number> {
	// 疎通確認だけ。accountId は保存しない。
	const me = (await jiraCall(
		{
			apiBase: `${CLOUD_API_BASE}/ex/jira/${sites[0]?.id}/rest/api/3`,
			authorization: `Bearer ${tokens.accessToken}`
		},
		'/myself'
	)) as { accountId?: string };

	if (!me.accountId) throw new SourceError('jira', 'Jira のユーザー情報を取得できませんでした。');

	const previous = new Map(
		listCredentialMeta<JiraMeta>(userId, 'jira').map((c) => [c.externalKey, c.meta])
	);

	for (const site of sites) {
		const meta: JiraMeta = {
			auth: 'oauth',
			baseUrl: site.url,
			siteName: site.name,
			cloudId: site.id,
			projects: previous.get(site.id)?.projects ?? []
		};
		// サイト単位で同一性を見る（cloudId は URL が変わっても不変）
		saveCredential(userId, 'jira', site.id, tokens.refreshToken, meta);
	}
	return sites.length;
}

export function listJiraConnections(userId: string) {
	return listCredentialMeta<JiraMeta>(userId, 'jira');
}

interface IssueInfo {
	summary?: string;
	project?: string;
}

interface SearchIssue {
	key?: string;
	fields?: { summary?: string; project?: { name?: string; key?: string } };
}

/** 1回の生成で見る課題数の上限。1件につき1リクエスト増えるので青天井にはできない。 */
const MAX_ISSUES = 200;

/**
 * 課題の変更履歴を同時に取る数。
 *
 * 直列だと 200件 × 1リクエストで1分を超えることがある。稼働表の生成は同期処理なので、
 * そのまま応答時間になる（CDN を挟むと 100秒で切られる）。
 * 一方で並列度を上げすぎると Jira のレート制限を踏むので、控えめに5本。
 */
const CONCURRENCY = 5;

/**
 * 対象期間に自分が触った課題を JQL で集める。
 *
 * Jira Cloud は課題検索を /rest/api/3/search から /rest/api/3/search/jql へ移した
 * （ページングが startAt からトークン方式になった）。古い方しか無い環境もありうるので、
 * 新しい方が 404/410 を返したら旧方式へ落とす。
 */
async function searchIssues(access: JiraAccess, jql: string): Promise<Map<string, IssueInfo>> {
	const issues = new Map<string, IssueInfo>();
	const add = (list: SearchIssue[]) => {
		for (const it of list) {
			if (!it.key || issues.size >= MAX_ISSUES) continue;
			issues.set(it.key, {
				summary: cleanLabel(it.fields?.summary),
				project: cleanLabel(it.fields?.project?.name ?? it.fields?.project?.key)
			});
		}
	};

	const q = `jql=${encodeURIComponent(jql)}&fields=summary,project&maxResults=100`;
	try {
		let token: string | undefined;
		for (;;) {
			const path = `/search/jql?${q}` + (token ? `&nextPageToken=${token}` : '');
			const r = (await jiraCall(access, path)) as {
				issues?: SearchIssue[];
				nextPageToken?: string;
				isLast?: boolean;
			};
			add(r.issues ?? []);
			token = r.nextPageToken;
			if (!token || r.isLast || issues.size >= MAX_ISSUES) break;
		}
		return issues;
	} catch (e) {
		if (!(e instanceof SourceError) || !/HTTP (404|410)/.test(e.message)) throw e;
	}

	// 旧エンドポイント（startAt によるページング）
	for (let startAt = 0; issues.size < MAX_ISSUES; startAt += 100) {
		const r = (await jiraCall(access, `/search?${q}&startAt=${startAt}`)) as {
			issues?: SearchIssue[];
		};
		const list = r.issues ?? [];
		add(list);
		if (list.length < 100) break;
	}
	return issues;
}

export async function fetchJiraTimestamps(
	userId: string,
	range: DateRange,
	allowed?: Set<string>
): Promise<SourceEvent[]> {
	const results = await forEachConnection<JiraMeta, SourceEvent[]>(
		userId,
		'jira',
		(cred) => fetchOne(userId, cred, range),
		allowed
	);
	return results.flat().sort(byTs);
}

interface History {
	created?: string;
	author?: { accountId?: string };
}

async function fetchOne(
	userId: string,
	cred: StoredCredential<JiraMeta>,
	range: DateRange
): Promise<SourceEvent[]> {
	const { projects } = cred.meta;
	const access = await accessFor(userId, cred);

	// 誰の操作かの判別に要るが保存はしていないので、ここで取り直す
	const me = (await jiraCall(access, '/myself')) as { accountId?: string };
	const accountId = me.accountId;
	if (!accountId) throw new SourceError('jira', 'Jira のユーザー情報を取得できませんでした。');
	const { start, end } = range;
	const after = addDays(start, -2);
	const before = addDays(end, 2);

	const scope = projects.length
		? ` AND project in (${projects.map((p) => `"${p.replace(/"/g, '')}"`).join(',')})`
		: '';
	const jql =
		`updated >= "${after}" AND updated <= "${before}"` +
		` AND (assignee = currentUser() OR reporter = currentUser())${scope}` +
		' ORDER BY updated DESC';

	const issues = await searchIssues(access, jql);

	const afterMs = Date.parse(`${after}T00:00:00Z`);
	const beforeMs = Date.parse(`${before}T23:59:59Z`);
	const issueChangelog = async ([key, info]: [string, IssueInfo]): Promise<SourceEvent[]> => {
		// changelog は本文を含まない。expand で課題と一緒に取れる。
		const r = (await jiraCall(access, `/issue/${key}?fields=summary&expand=changelog`)) as {
			changelog?: { histories?: History[] };
		};

		const out: SourceEvent[] = [];
		for (const h of r.changelog?.histories ?? []) {
			if (h.author?.accountId !== accountId || !h.created) continue;
			const ms = Date.parse(h.created);
			if (!Number.isFinite(ms) || ms < afterMs || ms > beforeMs) continue;
			out.push({
				ts: Math.floor(ms / 1000),
				label: info.summary ? `${key}: ${info.summary}` : key,
				// 課題が作業の単位。プロジェクト名は粗すぎて「その日なにをしたか」にならない
				group: info.summary ?? info.project
			});
		}
		return out;
	};

	const events: SourceEvent[] = [];
	for (const r of await mapLimit([...issues], CONCURRENCY, issueChangelog)) events.push(...r);

	events.sort(byTs);
	return events;
}
