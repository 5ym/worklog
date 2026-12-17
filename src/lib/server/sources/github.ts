import * as env from '$app/env/private';
import { addDays, type DateRange } from '#lib/worklog/dates.js';
import { mapLimit } from '#lib/worklog/pool.js';
import {
	forEachConnection,
	listCredentialMeta,
	saveCredential,
	type StoredCredential
} from '../credentials';
import { byTs, cleanLabel, type SourceEvent } from './event';
import { installationToken } from '../github-app';
import { fetchWithRetry, rateLimited, SourceError } from '../http';

/**
 * GitHub コミットを活動イベントとして取り込む。
 *
 * PAT ではなく GitHub App のインストールで接続する。理由は2つ:
 *  - PAT(classic) はアカウント全体に効いてしまう。App なら本人がインストール時に
 *    リポジトリを選べるので、預ける範囲を本人が決められる。
 *  - 「発行 → スコープ選択 → 期限設定 → コピペ」の手順が丸ごと消える。
 *
 * ログイン用の OAuth App とは別のアプリ。ログインのスコープは read:user のままにしておく
 * （docs/decisions/0003）ための分離をここでも維持している。
 */

// E2E ではスタブサーバーへ向ける。未設定なら本物。
const GITHUB_API = env.GITHUB_API_BASE || 'https://api.github.com';

/** インストール先のリポジトリ数の上限。1リポジトリ1リクエストなので青天井にはできない。 */
const MAX_REPOS = 100;
/** リポジトリごとのコミット取得ページ数の上限（100件/ページ）。 */
const MAX_COMMIT_PAGES = 5;
/** 同時に叩くリポジトリ数。GitHub の secondary rate limit を踏まない程度に抑える。 */
const CONCURRENCY = 6;

export interface GithubMeta {
	/** GitHub App のインストール ID。これ自体は秘密ではないが、資格情報と同じ行に持つ。 */
	installationId: string;
	/** インストール先（個人アカウント名または org 名） */
	account: string;
	/** コミットの author として照合する GitHub ログイン名 */
	login: string;
	/** 'selected' なら本人が選んだリポジトリのみ、'all' なら全部 */
	repositorySelection: string;
	repoCount: number;
}

async function ghFetch(url: string, token: string): Promise<Response> {
	return fetchWithRetry(
		url,
		{
			headers: {
				Authorization: `Bearer ${token}`,
				Accept: 'application/vnd.github+json',
				'User-Agent': 'worklog',
				'X-GitHub-Api-Version': '2022-11-28'
			}
		},
		{ source: 'github', isRateLimited: rateLimited.statusOrRemaining }
	);
}

interface RepoPage {
	repositories?: { full_name?: string; pushed_at?: string | null }[];
	total_count?: number;
}

/**
 * インストールが読めるリポジトリの一覧。ここが空なら連携しても何も取れない。
 *
 * `since` を渡すと、**その時刻以降に push されていないリポジトリを落とす**。
 * 対象月にコミットがあるなら push はそれ以降に起きているので、落としても取りこぼさない。
 * インストール先が多い人ほど効く（100リポジトリ中3つしか触っていない、はよくある）。
 */
async function listRepos(token: string, since?: string): Promise<string[]> {
	const sinceMs = since ? Date.parse(since) : NaN;
	const names: string[] = [];

	for (let page = 1; names.length < MAX_REPOS; page++) {
		const res = await ghFetch(`${GITHUB_API}/installation/repositories?per_page=100&page=${page}`, token);
		if (!res.ok) {
			throw new SourceError('github', `GitHub のリポジトリ一覧を取得できませんでした (HTTP ${res.status})。`);
		}
		const json = (await res.json()) as RepoPage;
		const all = json.repositories ?? [];
		for (const r of all) {
			if (!r.full_name) continue;
			if (Number.isFinite(sinceMs) && r.pushed_at) {
				const pushed = Date.parse(r.pushed_at);
				if (Number.isFinite(pushed) && pushed < sinceMs) continue;
			}
			names.push(r.full_name);
		}
		if (all.length < 100) break;
	}
	return names.slice(0, MAX_REPOS);
}

/**
 * インストール完了後の保存。installation_id は GitHub からのリダイレクトで渡ってくる。
 * ここでトークンを一度発行してみるのは、権限不足やインストール直後の伝播漏れを
 * 「保存できた」と誤表示しないため。
 */
export async function connectGithubInstallation(
	userId: string,
	installationId: string,
	login: string
): Promise<GithubMeta> {
	const id = installationId.trim();
	if (!/^\d+$/.test(id)) throw new SourceError('github', 'インストール ID が不正です。');

	const token = await installationToken(GITHUB_API, id);

	const res = await ghFetch(`${GITHUB_API}/installation/repositories?per_page=100`, token);
	if (!res.ok) {
		throw new SourceError('github', `GitHub のリポジトリ一覧を取得できませんでした (HTTP ${res.status})。`);
	}
	const json = (await res.json()) as RepoPage & {
		repository_selection?: string;
		repositories?: { full_name?: string; owner?: { login?: string } }[];
	};
	const repos = json.repositories ?? [];

	const meta: GithubMeta = {
		installationId: id,
		account: repos[0]?.owner?.login ?? repos[0]?.full_name?.split('/')[0] ?? '',
		login,
		repositorySelection: json.repository_selection ?? 'selected',
		repoCount: json.total_count ?? repos.length
	};

	// secret 列は暗号化前提の必須項目。App では秘密鍵側がサーバーにあるので
	// インストール ID を入れておく（漏れても単体では何もできない）。
	// 個人アカウントと org の両方に入れることがあるので、インストール単位で持つ。
	saveCredential(userId, 'github', id, id, meta);
	return meta;
}

export function listGithubConnections(userId: string) {
	return listCredentialMeta<GithubMeta>(userId, 'github');
}

interface Commit {
	commit?: { author?: { date?: string }; committer?: { date?: string }; message?: string };
}

/**
 * author date と committer date の**両方**を活動時刻として拾う。
 *
 * 普通のコミットでは2つは同一なので、重ねても同じ瞬間が1点に潰れるだけ。
 * 差が出るのは rebase・amend・cherry-pick をしたときで、そこでは
 * 「書いた時刻」と「入れ直した時刻」の**どちらも実際に手を動かしていた瞬間**になる。
 * 片方を選ばせると、その分の稼働が落ちる。
 *
 * PAT 時代は search/commits に author-date か committer-date のどちらかしか
 * 渡せなかったので選択式にしていたが、App 方式ではコミットが両方の日時を持って返る。
 */
async function repoCommits(
	fullName: string,
	token: string,
	login: string,
	since: string,
	until: string
): Promise<SourceEvent[]> {
	const out: SourceEvent[] = [];
	for (let page = 1; page <= MAX_COMMIT_PAGES; page++) {
		const url =
			`${GITHUB_API}/repos/${fullName}/commits` +
			`?author=${encodeURIComponent(login)}&since=${since}&until=${until}&per_page=100&page=${page}`;
		const res = await ghFetch(url, token);

		// 空リポジトリは 409、権限の外れたリポジトリは 404。どちらも「そのリポジトリには何も無い」
		// として静かに飛ばす。1リポジトリの都合で月全体の集計を落とさない。
		if (res.status === 409 || res.status === 404) return out;
		if (!res.ok) {
			throw new SourceError('github', `GitHub のコミット取得に失敗しました (HTTP ${res.status})。`);
		}

		const items = (await res.json()) as Commit[];
		for (const it of items) {
			// コミットメッセージの1行目を作業の見出しに使う。どのリポジトリかも添える
			// （常駐先ではプロジェクト名が分かることに意味がある）。
			const subject = cleanLabel(it.commit?.message);
			const repo = fullName.split('/')[1] ?? fullName;
			const label = subject ? `${repo}: ${subject}` : undefined;

			// 同じコミット内の重複は落とす（大半のコミットは2つの日時が同一）
			const seconds = new Set<number>();
			for (const iso of [it.commit?.author?.date, it.commit?.committer?.date]) {
				const ms = iso ? Date.parse(iso) : NaN;
				if (Number.isFinite(ms)) seconds.add(Math.floor(ms / 1000));
			}
			for (const ts of seconds) out.push({ ts, label, group: repo });
		}
		if (items.length < 100) break;
	}
	return out;
}

export async function fetchGithubTimestamps(
	userId: string,
	range: DateRange,
	allowed?: Set<string>
): Promise<SourceEvent[]> {
	const results = await forEachConnection<GithubMeta, SourceEvent[]>(userId, 'github', (cred) =>
		fetchOne(cred, range), allowed
	);
	return results.flat().sort(byTs);
}

async function fetchOne(cred: StoredCredential<GithubMeta>, range: DateRange): Promise<SourceEvent[]> {
	const { installationId, login } = cred.meta;
	if (!installationId) {
		throw new SourceError(
			'github',
			'GitHub の連携方式が変わりました。連携画面から接続し直してください。'
		);
	}

	const { start, end } = range;
	// 月境界をまたぐ稼働を拾うため前後に余白を取る（集計側で当日に丸める）
	const since = `${addDays(start, -2)}T00:00:00Z`;
	const until = `${addDays(end, 2)}T23:59:59Z`;

	const token = await installationToken(GITHUB_API, installationId);
	// その期間に push されていないリポジトリは、そもそも見に行かない
	const repos = await listRepos(token, since);

	const events: SourceEvent[] = [];
	for (const r of await mapLimit(repos, CONCURRENCY, (repo) =>
		repoCommits(repo, token, login, since, until)
	)) {
		events.push(...r);
	}

	events.sort(byTs);
	return events;
}
