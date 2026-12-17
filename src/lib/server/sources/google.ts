import { addDays, type DateRange } from '#lib/worklog/dates.js';
import {
	forEachConnection,
	listCredentialMeta,
	saveCredential,
	type StoredCredential
} from '../credentials';
import { byTs, cleanLabel, type SourceEvent } from './event';
import { ensureOk, fetchWithRetry, rateLimited, SourceError } from '../http';
import {
	DRIVE_ACTIVITY_API_BASE,
	DRIVE_API_BASE,
	fetchAccount,
	refreshAccessToken,
	type GoogleTokens
} from '../google-oauth';

/**
 * Google ドライブの活動時刻を取り込む。
 *
 * **資料を書く仕事の稼働は、コミットにもチャットにも出ない。** 議事録・設計書・報告書を
 * ドキュメントで書いている時間は、他のソースからは丸ごと欠ける。そこを埋めるためのもの。
 *
 * ## 階層ごとにまとめて引く
 *
 * 活動記録の問い合わせには「どのファイルか」「どの階層の下か」のどちらかが要る。
 * **ファイルごとに引く形は実データで成立しなかった。** ある利用者の1か月を測ったところ、
 * 自分が編集したファイルは**共有ドライブ1つで998件**あり（同期クライアントが大量に触る）、
 * 1件0.6秒として1分以上かかった。
 *
 * なので階層（マイドライブ＝items/root と共有ドライブ）単位でまとめて引き、
 * **自分の操作だけ残す**。同じ1か月がファイル単位の56秒に対して0.4〜12秒で済む。
 *
 * 共有ドライブの一覧 API（drives.list）は**中身を読めるスコープを要求する**ので使えない
 * （実際に 403 を返す）。代わりに「最近自分が触ったファイル」の driveId から拾う。
 *
 * ## 完全ではない
 *
 * 共有ドライブの活動記録には組織全員の操作が入る（実データで4000件近くのうち自分は13件）。
 * API 側で人を絞れないので全部読んでから捨てるしかなく、ページ数と時間で頭を止めている。
 * **活動の多い共有ドライブでは取りこぼしうる。** 稼働表は他のソースと合わせて作るものなので、
 * 完全性より生成が終わることを優先している。
 *
 * ## 活動記録の時刻の扱い
 *
 * まとめられた編集は1点の時刻ではなく**期間**（timeRange）で返る。開始と終了の両方を
 * イベントにしている。「10:00から11:30まで書いていた」を1点に潰すと、その間が
 * 空白時間として休憩判定に食われる。
 */

export interface GoogleMeta {
	/** Google アカウントの安定した ID。接続の同一性はこれで見る。 */
	sub: string;
	email: string;
}

/**
 * 共有ドライブをいくつまで見るか。
 * 一覧 API（drives.list）は中身を読めるスコープを要求するので使えない。
 * 代わりに「最近自分が触ったファイル」から ID を拾う。
 */
const MAX_SHARED_DRIVES = 3;

/** 共有ドライブの ID を拾うために読むファイル一覧のページ数。 */
const MAX_DISCOVERY_PAGES = 2;

/** 1つの階層あたりの活動記録のページ数。 */
const MAX_ACTIVITY_PAGES = 8;

/**
 * 1接続あたりの打ち切り時間。
 *
 * 共有ドライブの活動記録には**組織全員の操作**が入る（実データで、1か月あたり
 * 4000件近くのうち自分のものは13件だった）。API 側で人を絞る手段が無いので、
 * 全部取ってから捨てるしかない。放っておくと生成が何十秒も伸びるため頭を止める。
 */
const DEADLINE_MS = 20_000;

async function googleCall(
	url: string,
	accessToken: string,
	init: RequestInit = {}
): Promise<unknown> {
	const res = await fetchWithRetry(
		url,
		{
			...init,
			headers: {
				Authorization: `Bearer ${accessToken}`,
				'Content-Type': 'application/json',
				...(init.headers ?? {})
			}
		},
		{ source: 'google', isRateLimited: rateLimited.statusOrRemaining }
	);

	await ensureOk(
		res,
		'google',
		'Google Drive API',
		'Google の連携が無効です。連携画面から繋ぎ直してください。'
	);
	return res.json();
}

/**
 * 接続からアクセストークンを作る。
 *
 * Jira と違いリフレッシュトークンはローテーションしないので、保存し直さない。
 * 失効しているときは refreshAccessToken が GoogleReauthRequired を投げ、
 * 画面には「繋ぎ直してください」と出る（**黙って0件にしない**）。
 */
const accessFor = (cred: StoredCredential<GoogleMeta>): Promise<string> =>
	refreshAccessToken(cred.secret);

export async function connectGoogle(userId: string, tokens: GoogleTokens): Promise<GoogleMeta> {
	if (!tokens.refreshToken) {
		throw new SourceError('google', 'Google のリフレッシュトークンを取得できませんでした。');
	}
	const account = await fetchAccount(tokens.accessToken);
	const meta: GoogleMeta = { sub: account.sub, email: account.email };
	saveCredential(userId, 'google', account.sub, tokens.refreshToken, meta);
	return meta;
}

export function listGoogleConnections(userId: string) {
	return listCredentialMeta<GoogleMeta>(userId, 'google');
}

/**
 * 最近自分が触ったファイルから共有ドライブの ID を拾う。
 *
 * `modifiedByMeTime` の降順で並べるので、先頭のページに出てくるのが
 * 「いま使っている共有ドライブ」になる。
 */
async function sharedDriveIds(accessToken: string): Promise<string[]> {
	const ids = new Set<string>();
	let pageToken: string | undefined;

	for (let page = 0; page < MAX_DISCOVERY_PAGES; page++) {
		const params = new URLSearchParams({
			q: 'trashed = false',
			fields: 'nextPageToken, files(driveId)',
			orderBy: 'modifiedByMeTime desc',
			pageSize: '100',
			corpora: 'allDrives',
			includeItemsFromAllDrives: 'true',
			supportsAllDrives: 'true'
		});
		if (pageToken) params.set('pageToken', pageToken);

		const json = (await googleCall(
			`${DRIVE_API_BASE}/drive/v3/files?${params}`,
			accessToken
		)) as { files?: { driveId?: string }[]; nextPageToken?: string };

		for (const f of json.files ?? []) if (f.driveId) ids.add(f.driveId);
		pageToken = json.nextPageToken;
		if (!pageToken || ids.size >= MAX_SHARED_DRIVES) break;
	}

	return [...ids].slice(0, MAX_SHARED_DRIVES);
}

interface Activity {
	timestamp?: string;
	timeRange?: { startTime?: string; endTime?: string };
	actors?: { user?: { knownUser?: { isCurrentUser?: boolean; personName?: string } } }[];
	targets?: { driveItem?: { title?: string } }[];
}

/**
 * その活動が本人のものか。
 *
 * **`isCurrentUser` だけを見てはいけない。** 実データでは常に `personName` のほうが返り、
 * `isCurrentUser` は付いてこなかった。これに気づかず前者だけで判定していたので、
 * 全部の活動が「他人のもの」に落ちて**取得件数が常に0**になっていた。
 * `personName` は `people/<Google アカウントの sub>` の形で、接続時に保存した sub と一致する。
 */
const isMine = (a: Activity, sub: string): boolean =>
	(a.actors ?? []).some(
		(actor) =>
			actor.user?.knownUser?.isCurrentUser === true ||
			actor.user?.knownUser?.personName === `people/${sub}`
	);

/** 活動1件から取り出す時刻。まとめられた編集は期間で返るので、開始と終了の両方を使う。 */
function timesOf(a: Activity): number[] {
	const seconds = new Set<number>();
	for (const iso of [a.timestamp, a.timeRange?.startTime, a.timeRange?.endTime]) {
		if (typeof iso !== 'string') continue;
		const ms = Date.parse(iso);
		if (Number.isFinite(ms)) seconds.add(Math.floor(ms / 1000));
	}
	return [...seconds];
}

/** 階層（マイドライブ or 共有ドライブ）ひとつ分の活動を読む。 */
async function scanAncestor(
	accessToken: string,
	ancestorName: string,
	group: string,
	filter: string,
	sub: string,
	range: { from: number; to: number },
	deadline: number
): Promise<SourceEvent[]> {
	const out: SourceEvent[] = [];
	let pageToken: string | undefined;

	for (let page = 0; page < MAX_ACTIVITY_PAGES; page++) {
		if (Date.now() > deadline) break;

		const json = (await googleCall(`${DRIVE_ACTIVITY_API_BASE}/v2/activity:query`, accessToken, {
			method: 'POST',
			body: JSON.stringify({
				ancestorName,
				filter,
				pageSize: 100,
				...(pageToken ? { pageToken } : {})
			})
		})) as { activities?: Activity[]; nextPageToken?: string };

		for (const a of json.activities ?? []) {
			if (!isMine(a, sub)) continue;
			const title = cleanLabel(a.targets?.find((t) => t.driveItem?.title)?.driveItem?.title);
			for (const ts of timesOf(a)) {
				if (ts < range.from || ts > range.to) continue;
				// **ファイルが作業の単位。** 「マイドライブ」では何を書いていたか分からない。
				// 名前が取れないときだけ階層（マイドライブ / 共有ドライブ）に落とす。
				out.push({ ts, label: title, group: title ?? group });
			}
		}

		pageToken = json.nextPageToken;
		if (!pageToken) break;
	}

	return out;
}

export async function fetchGoogleTimestamps(
	userId: string,
	range: DateRange,
	allowed?: Set<string>
): Promise<SourceEvent[]> {
	const results = await forEachConnection<GoogleMeta, SourceEvent[]>(
		userId,
		'google',
		(cred) => fetchOne(cred, range),
		allowed
	);
	return results.flat().sort(byTs);
}

async function fetchOne(cred: StoredCredential<GoogleMeta>, period: DateRange): Promise<SourceEvent[]> {
	const accessToken = await accessFor(cred);
	const deadline = Date.now() + DEADLINE_MS;

	// 稼働日の境界とタイムゾーンの分だけ前後に広げて取り、絞り込みは集計側に任せる
	const { start, end } = period;
	const from = `${addDays(start, -2)}T00:00:00Z`;
	const to = `${addDays(end, 2)}T23:59:59Z`;
	const range = { from: Date.parse(from) / 1000, to: Date.parse(to) / 1000 };
	const filter = `time >= "${from}" AND time <= "${to}"`;

	// マイドライブは必ず見る。共有ドライブは拾えた分だけ。
	// 案件の見出しは階層の別（マイドライブ / 共有ドライブ）にする。共有ドライブの名前は
	// 一覧 API が使えないので取れないが、常駐先の資料かどうかはこれで分かる。
	const ancestors = [{ name: 'items/root', group: 'マイドライブ' }];
	try {
		for (const id of await sharedDriveIds(accessToken)) {
			ancestors.push({ name: `items/${id}`, group: '共有ドライブ' });
		}
	} catch {
		// 共有ドライブの探索に失敗しても、マイドライブの分は返す
	}

	const events: SourceEvent[] = [];
	for (const a of ancestors) {
		events.push(
			...(await scanAncestor(accessToken, a.name, a.group, filter, cred.meta.sub, range, deadline))
		);
	}

	events.sort(byTs);
	return events;
}
