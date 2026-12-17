import * as env from '$app/env/private';
import { addDays, type DateRange } from '#lib/worklog/dates.js';
import {
	forEachConnection,
	listCredentialMeta,
	saveCredential,
	type StoredCredential
} from '../credentials';
import { byTs, cleanLabel, type SourceEvent } from './event';
import { fetchWithRetry, SourceError } from '../http';

/**
 * Slack Web API クライアント。
 *
 * search.messages はユーザートークン(xoxp-)専用で、必要なスコープは search:read。
 * このスコープは Slack Marketplace のガイドラインで拒否スコープに名指しされているため
 * 配布アプリでは使えない。ユーザー自身が内部アプリを作る前提で成立している。
 */

// E2E ではスタブサーバーへ向ける。未設定なら本物。
const API = env.SLACK_API_BASE || 'https://slack.com/api/';

/** search.messages は Tier 2 (20 req/min)。1ページ100件なので上限5000件で打ち切る。 */
const MAX_PAGES = 50;

export interface SlackMeta {
	slackUserId: string;
	teamName: string;
	teamId: string;
}

function describeSlackError(method: string, error: string): string {
	switch (error) {
		case 'not_allowed_token_type':
			return 'このトークンでは search.messages を呼べません。ボットトークン(xoxb-)ではなくユーザートークン(xoxp-)を貼ってください。';
		case 'missing_scope':
			return 'トークンに search:read スコープがありません。アプリの User Token Scopes に search:read を追加して再インストールしてください。';
		case 'invalid_auth':
		case 'token_revoked':
		case 'account_inactive':
			return 'Slack トークンが無効になっています。貼り直してください。';
		case 'ratelimited':
			return 'Slack のレート制限に達しました。しばらく待ってからやり直してください。';
		default:
			return `Slack API ${method} でエラーが返りました: ${error}`;
	}
}

async function slackCall(
	method: string,
	token: string,
	params: Record<string, string | number> = {}
): Promise<Record<string, unknown>> {
	const body = new URLSearchParams();
	for (const [k, v] of Object.entries(params)) body.set(k, String(v));

	const res = await fetchWithRetry(
		API + method,
		{
			method: 'POST',
			headers: {
				Authorization: `Bearer ${token}`,
				'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8'
			},
			body
		},
		{ source: 'slack', fallbackWaitSec: 5 }
	);

	// Slack は HTTP 200 で ok:false を返すので、ステータスではなく本文で判定する
	const json = (await res.json()) as Record<string, unknown> & { ok?: boolean; error?: string };
	if (!json.ok) {
		throw new SourceError('slack', describeSlackError(method, json.error ?? 'unknown_error'));
	}
	return json;
}

export async function verifySlackToken(token: string): Promise<SlackMeta> {
	const auth = (await slackCall('auth.test', token)) as unknown as {
		user_id: string;
		team: string;
		team_id: string;
	};
	return { slackUserId: auth.user_id, teamName: auth.team, teamId: auth.team_id };
}

export async function connectSlack(userId: string, rawToken: string): Promise<SlackMeta> {
	const token = rawToken.trim();
	if (!token) throw new SourceError('slack', 'トークンが空です。');
	if (token.startsWith('xoxb-')) {
		throw new SourceError(
			'slack',
			'ボットトークン(xoxb-)が貼られています。検索 API はユーザートークン(xoxp-)専用です。OAuth & Permissions ページの "User OAuth Token" をコピーしてください。'
		);
	}
	if (!token.startsWith('xoxp-')) {
		throw new SourceError('slack', 'ユーザートークンは xoxp- で始まります。貼り付け内容を確認してください。');
	}

	const meta = await verifySlackToken(token); // 保存前に必ず疎通確認する
	// ワークスペース単位で同一性を見る。トークンを貼り直したら更新、別のワークスペースなら追加。
	saveCredential(userId, 'slack', meta.teamId, token, meta);
	return meta;
}

export function listSlackConnections(userId: string) {
	return listCredentialMeta<SlackMeta>(userId, 'slack');
}

/**
 * 指定月の本人の投稿タイムスタンプを集める。
 * タイムゾーン差でこぼさないよう前後2日ずつ広げて検索し、集計側で厳密に月フィルタする。
 */
export async function fetchSlackTimestamps(
	userId: string,
	range: DateRange,
	allowed?: Set<string>
): Promise<{ events: SourceEvent[]; truncated: boolean }> {
	const results = await forEachConnection<SlackMeta, { events: SourceEvent[]; truncated: boolean }>(
		userId,
		'slack',
		(cred) => fetchOne(cred, range),
		allowed
	);

	return {
		events: results.flatMap((r) => r.events).sort(byTs),
		// 1ワークスペースでも取りこぼしたら警告を出す（実際より短く出る可能性があるため）
		truncated: results.some((r) => r.truncated)
	};
}

/** search.messages が返す投稿先。DM かどうかは名前ではなくフラグで分かる。 */
interface SlackChannel {
	name?: string;
	is_im?: boolean;
	is_mpim?: boolean;
}

/**
 * 投稿先の見出し。
 *
 * ## DM をチャンネル名として出さない
 *
 * **DM の `name` はチャンネル名ではなく相手のユーザー ID** が入る（`U0ATRHK2ZL3` の形）。
 * そのまま出すと稼働表に `#U0ATRHK2ZL3` と並び、本人にも読めない。
 *
 * 複数人 DM は `mpdm-s.tanaka--t.suzuki--1` のように**相手の名前がそのまま入る**。
 * 稼働表は提出する書類なので、他人の名前を運んでしまうのは見出しの取り方として行き過ぎる
 * （本文を取らないのと同じ理由）。
 *
 * どちらも「DM」「グループDM」にまとめる。稼働表に書くのは案件の単位で、
 * DM は案件ではない。まとめたほうが件数も1行に収まって読みやすい。
 *
 * フラグが付かない応答も見ているので、名前の形でも判定する。**片方だけだと、
 * 判定漏れが「読めない見出し」ではなく「他人の名前」として出てしまう。**
 */
function channelLabel(channel: SlackChannel | undefined): string | undefined {
	const name = cleanLabel(channel?.name);
	if (channel?.is_mpim || name?.startsWith('mpdm-')) return 'グループDM';
	if (channel?.is_im || (name && /^U[A-Z0-9]{6,}$/.test(name))) return 'DM';
	return name ? `#${name}` : undefined;
}

async function fetchOne(
	cred: StoredCredential<SlackMeta>,
	range: DateRange
): Promise<{ events: SourceEvent[]; truncated: boolean }> {
	const { start, end } = range;
	const query = `from:<@${cred.meta.slackUserId}> after:${addDays(start, -2)} before:${addDays(end, 2)}`;

	const events: SourceEvent[] = [];
	let page = 1;
	let pages = 1;

	do {
		const r = (await slackCall('search.messages', cred.secret, {
			query,
			count: 100,
			page,
			sort: 'timestamp',
			sort_dir: 'asc'
		})) as unknown as {
			messages?: {
				matches?: { ts?: string; user?: string; channel?: SlackChannel }[];
				paging?: { pages?: number };
			};
		};

		pages = r.messages?.paging?.pages ?? 1;
		for (const m of r.messages?.matches ?? []) {
			if (m.user && m.user !== cred.meta.slackUserId) continue; // 念のため
			const ts = Number(m.ts);
			if (!Number.isFinite(ts)) continue;
			// **本文は取らない。** 投稿先だけを「どこで動いていたか」の手がかりにする。
			const name = channelLabel(m.channel);
			// チャンネルは案件の単位でもあるので group と label が同じになる
			events.push({ ts, label: name, group: name });
		}
		page++;
	} while (page <= pages && page <= MAX_PAGES);

	events.sort(byTs);
	return { events, truncated: pages > MAX_PAGES };
}
