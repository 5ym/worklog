import { createHash } from 'node:crypto';
import { addDays, type DateRange } from '#lib/worklog/dates.js';
import { mapLimit } from '#lib/worklog/pool.js';
import { byTs, cleanLabel, type SourceEvent } from './event';
import { ensureOk, fetchWithRetry, rateLimited, SourceError } from '../http';

/**
 * Plane の取得の中身（API の呼び出し・レート制限・使い回し・時間切れ）。
 *
 * 接続の保存（DB）とは分けてある。DB と $app/env に触れないので、スタブの fetch で試験できる。
 * 取り方の理由は docs/decisions/0016・0017。
 *
 * **遅さの元は呼ぶ回数。** Plane は API キーごとに毎分60回までで、作業項目1件ごとに
 * 活動とコメントを別々に引くしかない（作業項目をまたいで引ける API は公開されていない）。
 * 1か月で作業項目が81件あれば160回を超え、待ちだけで2分になる。そこで
 *   - 一度引いた作業項目の活動・コメントはプロセスの中で使い回す（過去の期間はずっと、今を含む期間は短く）
 *   - 作業時間の記録（worklogs）が無い版と分かったら、その接続では以後呼ばない
 *   - 一覧は1ページを最大（1000件）にして、ページ送りを減らす
 *   - 1回の生成で待つのは DEADLINE_MS まで。残りは裏で取り続け、次に開いたときに使う
 */

/** 接続に保存する情報。個人を識別する値は持たない（0016）。 */
export interface PlaneMeta {
	/** インスタンスのオリジン（API は `${baseUrl}/api/v1/`） */
	baseUrl: string;
	/** ワークスペースの slug */
	workspace: string;
	/** プロジェクト識別子（WEB など）での絞り込み（任意） */
	projects: string[];
}

/** 取得に要るぶんだけの接続。保存形式（StoredCredential）に依存させない。 */
export interface PlaneConn {
	id: string;
	secret: string;
	meta: PlaneMeta;
}

/**
 * 同時に投げる数（API キーごと）。
 * 枠（毎分60回）の中なら速く投げきるほど早く終わる。枠を超える分は数を増やしても速くならない
 * （待ちになるだけ）ので、相手のサーバーを叩きすぎない程度に留める。
 */
const CONCURRENCY = 4;

/**
 * 裏の取得（活動・コメント）が残しておく枠の数。一覧（priority）だけがここを使える。
 * 裏の取得が枠を使い切っていると、次の生成の一覧が窓の空き（最長で数十秒）を待ち、
 * 12秒の打ち切りで Plane が0件になる（本番 2026-11-21、9月の2回目は一覧まで80秒）。
 * プロジェクトの一覧と作業項目の一覧がすぐ通るぶんだけ残す。
 */
const HEADROOM = 3;

/**
 * 作業項目の一覧（期間ごと）を使い回す時間。その一覧で始めた取得が続いている間はずっと使う。
 * 同じ月を開き直したとき、一覧を引き直さずに裏の取得の結果を待てる。
 * 今を含む期間でも、遅れるのはこの間の更新だけ（活動の使い回しは FRESH_MS で別に区切る）。
 */
const LIST_TTL_MS = 60_000;

/** Plane のレート制限の窓。古い呼び出しから順に窓を出て、1回ずつ枠が戻る（DRF の SimpleRateThrottle）。 */
const WINDOW_MS = 60_000;

/** 窓から出たと見なすまでの余裕。サーバーは届いた時刻で数えるので、送った時刻より少し遅い。 */
const WINDOW_MARGIN_MS = 1_000;

/** 1つの一覧で読むページ数の上限。壊れた相手でも必ず止まるようにするための保険。 */
const MAX_PAGES = 10;

/**
 * 1ページの件数。今の Plane は 1000 まで受け付ける（文書は 100 と書いているが、
 * サーバーの paginator は max_per_page=1000）。古い版が 400 を返したら 100 に落とす。
 */
const BIG_PAGE = 1000;
const SMALL_PAGE = 100;

/**
 * 1回の生成で見る作業項目の上限。
 * 使い回しの無い1件は2回（活動・コメント）呼ぶので、100件で200回、枠いっぱいで3分ちょっと。
 * 画面は DEADLINE_MS で返すので応答は遅くならないが、裏の取得が長くなるほど
 * 「開き直しても埋まっていない」が続く。3分台で埋まるところで止める。
 */
export const MAX_ITEMS = 100;

/**
 * 1回の生成で Plane を待つ時間。これを過ぎたら取れた分で稼働表を出す（残りは裏で続ける）。
 * Gateway の既定の時間切れ（15秒）と、他のソース（Google は1か月で十数秒）に合わせる。
 */
export const DEADLINE_MS = 12_000;

/**
 * 今を含む期間で、作業項目の更新日時が変わっていなければ使い回す時間。
 * Plane はコメントを足しても作業項目の updated_at を変えない（IssueComment の保存は Issue を保存しない）ので、
 * 更新日時だけを鍵にすると新しいコメントがいつまでも入らない。そこを短い時間で区切る。
 */
const FRESH_MS = 10 * 60_000;

/** 時計のずれの余裕。取った時刻より少し前までに終わる期間だけを「過去」と見なす。 */
const CLOCK_MARGIN_MS = 5 * 60_000;

/** 本人の ID を使い回す時間。保存はしない（プロセスの中だけ）。 */
const ME_TTL_MS = 60 * 60_000;

/** 作業時間の記録が「無い」と分かったあと、もう一度確かめるまでの時間（版を上げたとき用）。 */
const WORKLOG_RECHECK_MS = 24 * 60 * 60_000;

/** 1接続で覚えておく作業項目の数。中身は自分の操作の時刻だけなので、1件あたり数百バイト。 */
const MAX_CACHED_ITEMS = 5_000;

/** 作業時間の記録（worklogs）が無いことを表す応答。Community 版には API 自体が無い。 */
const WORKLOG_UNAVAILABLE = [400, 402, 403, 404];

const ms = (iso: string | undefined): number => (iso ? Date.parse(iso) : Number.NaN);

/** 例外にしなかったエラー応答。 */
interface Missing {
	missing: number;
}
const isMissing = (r: unknown): r is Missing =>
	typeof r === 'object' && r !== null && !Array.isArray(r) && 'missing' in r;
/** 一覧が取れなかったら空として扱う。 */
const itemsOf = <T>(r: Collected<T> | Missing): T[] => (isMissing(r) ? [] : r.items);

interface Page<T> {
	results?: T[];
	next_cursor?: string;
	next_page_results?: boolean;
}

/**
 * API キーごとのレート制限と同時実行数。同じキーの接続（ワークスペース違いなど）で分け合う。
 *
 * Plane は「直近60秒の呼び出し数」で数え、`X-RateLimit-Reset` は常に「今から60秒後」を返す。
 * Reset まで待つと窓が丸ごと空くまで待つことになるので、自分が送った時刻を覚えておき、
 * **一番古いものが窓を出た時点で次を送る。** 自分の知らない呼び出し（別の道具で同じキーを使った分）で
 * 外れたら 429 になり、Retry-After の正しい待ち（fetchWithRetry）で補われる。
 *
 * 送る前に枠を1つ取っておく（応答を待っている分も数える）ので、残りが少ないときは
 * 同時の数が自然に1本まで下がり、全員が同時に 429 を踏むことはない。
 */
export class RateLimiter {
	private remaining = Number.POSITIVE_INFINITY;
	private resetAt = 0;
	/** Reset を過ぎて1回だけ試した、その Reset の時刻。同じ Reset で何本も試さない */
	private probedReset = 0;
	/** 自分が送った時刻（古い順）。窓の中のものだけを持つ。 */
	private sent: number[] = [];
	private inflight = 0;
	/**
	 * 同時の数。一覧（priority）と裏の取得で別々に数える。裏の取得は枠を待つ間も同時の数を握ったまま
	 * 眠るので、分けないと一覧が同時の数の空きを待ち、残しておいた枠（HEADROOM）まで届かない
	 */
	private lanes = {
		background: { active: 0, waiters: [] as (() => void)[] },
		priority: { active: 0, waiters: [] as (() => void)[] }
	};
	/** 枠を待って眠っているもの。応答で枠が戻ったら起こす */
	private sleepers = new Set<() => void>();
	/** 枠を待っている一覧の数。これが残っている間、裏の取得は枠を取らない */
	private priorityWaiting = 0;
	/** 枠が空くのを待った合計。生成の所要時間の内訳に出す。 */
	waitedMs = 0;

	/** windowMs は試験で短くするためだけにある。 */
	constructor(private readonly windowMs = WINDOW_MS) {}

	async acquire(priority: boolean) {
		const lane = priority ? this.lanes.priority : this.lanes.background;
		if (lane.active < CONCURRENCY) lane.active++;
		// 空いた枠は release から直接手渡しされる
		else await new Promise<void>((r) => lane.waiters.push(r));
		if (!priority) return this.reserve(false);
		this.priorityWaiting++;
		try {
			await this.reserve(true);
		} finally {
			this.priorityWaiting--;
			// 一覧が通ったら、譲って待っていた裏の取得を起こす
			if (this.priorityWaiting === 0) this.wakeAll();
		}
	}

	private wakeAll() {
		for (const wake of [...this.sleepers]) wake();
	}

	/** acquire と同じ priority で呼ぶ。 */
	release(res: Response | undefined, priority: boolean) {
		this.inflight--;
		if (res) this.observe(res);
		const lane = priority ? this.lanes.priority : this.lanes.background;
		const next = lane.waiters.shift();
		if (next) next();
		else lane.active--;
	}

	/** ms だけ眠る。その間に応答で枠が戻ったら（observe）早めに起きる。 */
	private nap(ms: number) {
		return new Promise<void>((resolve) => {
			const wake = () => {
				clearTimeout(timer);
				this.sleepers.delete(wake);
				resolve();
			};
			const timer = setTimeout(wake, ms);
			this.sleepers.add(wake);
		});
	}

	/** 一覧（priority）は残りが1つでもあれば通る。裏の取得は HEADROOM を残し、一覧が待っている間は譲る。 */
	private async reserve(priority: boolean) {
		const floor = priority ? 0 : HEADROOM;
		const blocked = () => this.remaining <= floor || (!priority && this.priorityWaiting > 0);
		while (blocked()) {
			const now = Date.now();
			// 早いほうまで待つ。Plane の Reset は常に「最後の応答から60秒後」なので、ふつうは窓のほうが早い。
			// Reset のほうが早いと言われたら（別の実装・設定）それを信じる
			const windowEnd = this.sent.length
				? this.sent[0] + this.windowMs + WINDOW_MARGIN_MS
				: Number.POSITIVE_INFINITY;
			const resetEnd = this.resetAt > now ? this.resetAt : Number.POSITIVE_INFINITY;
			// 残りはあって一覧に譲っているだけなら、一覧が通ったところで起こされる（念のため1秒で見直す）
			const until = this.remaining > floor ? now + 1_000 : Math.min(windowEnd, resetEnd);
			// どちらも分からない（誰かが試している最中）なら、その応答を待つ
			await this.nap(Number.isFinite(until) ? Math.max(0, until - now) : 1_000);
			this.waitedMs += Date.now() - now;
			if (!blocked()) break;

			// 窓から出た分だけ枠が戻る。**窓が空いていないのに足さない**（何本も同時に起きても送りすぎない）
			const after = Date.now();
			while (this.sent.length && this.sent[0] + this.windowMs <= after) {
				this.sent.shift();
				this.remaining++;
			}
			// Reset を過ぎたらサーバーは数え直している。残りは分からないので1本だけ試し、応答で合わせる
			// （Reset を過ぎたのは60秒だれも呼んでいないということなので、窓は空いている。裏の取得でも通れる数にする）
			if (
				this.remaining <= floor &&
				this.resetAt &&
				this.resetAt <= after &&
				this.probedReset !== this.resetAt
			) {
				this.probedReset = this.resetAt;
				this.remaining = floor + 1;
			}
		}
		this.remaining--;
		this.inflight++;
		const now = Date.now();
		while (this.sent.length && this.sent[0] + this.windowMs <= now) this.sent.shift();
		this.sent.push(now);
	}

	/** 応答のヘッダで残りを合わせる。まだ応答を待っている自分の分は差し引く（数えられていないかもしれない）。 */
	private observe(res: Response) {
		const remaining = Number(res.headers.get('x-ratelimit-remaining'));
		if (res.headers.has('x-ratelimit-remaining') && Number.isFinite(remaining)) {
			this.remaining = remaining - this.inflight;
			// サーバーの数はすでに窓を出たものを除いている。手元でも除き、あとで二重に戻さない
			const now = Date.now();
			while (this.sent.length && this.sent[0] + this.windowMs <= now) this.sent.shift();
		}
		// Plane はリセットの時刻を UTC の epoch 秒で返す
		const reset = Number(res.headers.get('x-ratelimit-reset'));
		if (Number.isFinite(reset) && reset > 0) this.resetAt = reset * 1000;
		if (this.remaining > 0) this.wakeAll();
	}
}

/** 活動・コメント・作業時間に共通する「誰が・いつ」。 */
interface Stamp {
	created_at?: string;
	actor?: string;
	created_by?: string;
	logged_by?: string;
}

/** 1つの作業項目について覚えておくもの。本文も件名も持たず、自分の操作の時刻だけ。 */
interface Cached {
	/** 取ったときの作業項目の updated_at */
	updatedMs: number;
	/**
	 * この時刻より新しい操作は全部取れている（活動とコメントをここまで遡った）。
	 * 最後のページまで読めたら -Infinity（作業項目の始めから全部）。1ページ1000件なので、ふつうはこちら
	 */
	fromMs: number;
	/** 取りに行った時刻。これより前の操作は全部取れている */
	fetchedMs: number;
	/** 自分の操作の時刻（ms） */
	mine: number[];
}

interface Target {
	projectId: string;
	itemId: string;
	updatedMs: number;
	label?: string;
	group?: string;
}

interface Project {
	id?: string;
	identifier?: string;
	name?: string;
	archived_at?: string | null;
	/** 参加しているか。公開プロジェクトは参加していなくても一覧に出るが、作業項目は 403 になる */
	is_member?: boolean;
}

/**
 * 1回の生成で呼んだ回数（種類ごと）と、429 で待った回数。
 * PlaneClient.calls は同じ接続の生成が並ぶと混ざるので、生成ごとに数える。
 * 作業項目の取得を別の生成と分け合ったときは、始めた側に数える。
 */
export class Tally {
	byKind: Record<string, number> = {};
	throttled = 0;
	get calls() {
		return Object.values(this.byKind).reduce((a, b) => a + b, 0);
	}
	count(path: string) {
		const kind =
			path.match(/\/(activities|comments|worklogs)\//)?.[1] ??
			(/\/(work-items|issues)\/\?/.test(path) ? 'items' : path.startsWith('/users/') ? 'me' : 'projects');
		this.byKind[kind] = (this.byKind[kind] ?? 0) + 1;
	}
	toString() {
		const names: Record<string, string> = {
			me: '本人',
			projects: 'プロジェクト',
			items: '一覧',
			activities: '活動',
			comments: 'コメント',
			worklogs: '作業時間'
		};
		const parts = Object.entries(this.byKind).map(([k, n]) => `${names[k] ?? k} ${n}`);
		return `${this.calls} 回（${parts.join('・')}）` + (this.throttled ? ` 429 ${this.throttled} 回` : '');
	}
}

/** 最後のページまで読めたか。読めていれば、打ち切りの条件より古いものも全部入っている。 */
interface Collected<T> {
	items: T[];
	complete: boolean;
}

interface ListCache {
	/** 読んでいる最中の生成が並んでも、一覧を引くのは1回 */
	targets: Promise<Target[]>;
	/** 取得を終えた時刻（それまでは Infinity） */
	at: number;
	/** この一覧で始めた取得が続いているか */
	running: boolean;
	/** 一覧を読み始めた時刻。取得が固まっても、古い一覧を使い続けない */
	startedAt: number;
}

/** 取得が続いていても、これより古い一覧は使わない（上限100件の取得は枠いっぱいで4分弱） */
const LIST_RUNNING_MAX_MS = 10 * 60_000;

const listFresh = (l: ListCache) =>
	l.running ? Date.now() - l.startedAt < LIST_RUNNING_MAX_MS : Date.now() - l.at <= LIST_TTL_MS;

interface WorkItem {
	id?: string;
	name?: string;
	sequence_id?: number;
	created_at?: string;
	updated_at?: string;
	created_by?: string;
	assignees?: (string | { id?: string })[];
}

/**
 * 1接続ぶんの API 呼び出しと、その接続で覚えておくもの。
 * **プロセスの中だけに持つ。** DB に入れないのは、活動の時刻を貯めること自体が
 * 「記録は保存しない」（report.ts）の線に近づくため。Pod が替われば一から取り直すだけ。
 */
export class PlaneClient {
	/** 作業項目の一覧のパス。古い版には /work-items/ が無く /issues/ だけがある。 */
	itemsPath: 'work-items' | 'issues' = 'work-items';
	private perPage = BIG_PAGE;
	private worklogs: { state: 'unknown' | 'yes' | 'no'; at: number } = { state: 'unknown', at: 0 };
	private probing: Promise<void> | null = null;
	private myId: { id: string; at: number } | null = null;
	private cache = new Map<string, Cached>();
	private pending = new Map<string, { fromMs: number; job: Promise<Cached> }>();
	/** 期間ごとの作業項目の一覧（LIST_TTL_MS） */
	lists = new Map<string, ListCache>();
	/** 呼んだ回数（試験用。生成ごとの内訳は Tally） */
	calls = 0;

	constructor(
		readonly baseUrl: string,
		private readonly apiKey: string,
		readonly limiter: RateLimiter = new RateLimiter()
	) {}

	/** `optional` に入っている状態は例外にせず `{ missing: 状態 }` を返す。 */
	async get(path: string, optional: number[] = [], priority = false, tally?: Tally): Promise<unknown> {
		await this.limiter.acquire(priority);
		let res: Response | undefined;
		try {
			this.calls++;
			tally?.count(path);
			res = await fetchWithRetry(
				`${this.baseUrl}/api/v1${path}`,
				{ headers: { 'X-API-Key': this.apiKey, Accept: 'application/json' } },
				{
					source: 'plane',
					fallbackWaitSec: 60,
					isRateLimited: (r) => {
						const limited = rateLimited.status429(r);
						if (limited && tally) tally.throttled++;
						return limited;
					}
				}
			);
		} finally {
			this.limiter.release(res, priority);
		}

		if (optional.includes(res.status)) return { missing: res.status } satisfies Missing;
		await ensureOk(
			res,
			'plane',
			'Plane API',
			'Plane の API キーが無効です。URL・ワークスペース・API キーを確認してください。',
			[401, 403]
		);
		return res.json();
	}

	/**
	 * カーソル方式の一覧を読み進める。
	 * `stop` が true を返したらそのページで打ち切る（新しい順に並べて、期間より古くなったら止める）。
	 */
	async collect<T>(
		path: string,
		{
			stop = () => false,
			optional = [],
			priority = false,
			tally
		}: { stop?: (page: T[]) => boolean; optional?: number[]; priority?: boolean; tally?: Tally } = {}
	): Promise<Collected<T> | Missing> {
		const out: T[] = [];
		let complete = false;
		let cursor: string | undefined;
		const sep = path.includes('?') ? '&' : '?';

		for (let i = 0; i < MAX_PAGES; i++) {
			// 古い版は 100 を超える per_page を 400 で断る。最初のページで分かるので、そこで落として読み直す
			// （カーソルにページの大きさが入っているので、途中のページでは落とせない）
			const probe = this.perPage > SMALL_PAGE && !cursor && !optional.includes(400);
			const url =
				`${path}${sep}per_page=${this.perPage}` +
				(cursor ? `&cursor=${encodeURIComponent(cursor)}` : '');
			const r = (await this.get(url, probe ? [...optional, 400] : optional, priority, tally)) as
				| Page<T>
				| T[]
				| Missing;
			if (isMissing(r)) {
				if (probe && r.missing === 400) {
					this.perPage = SMALL_PAGE;
					i--;
					continue;
				}
				return r;
			}
			if (Array.isArray(r)) {
				out.push(...r);
				complete = true;
				break;
			}
			const page = r.results ?? [];
			out.push(...page);
			if (page.length === 0 || !r.next_page_results || !r.next_cursor || r.next_cursor === cursor) {
				complete = true;
				break;
			}
			if (stop(page)) break;
			cursor = r.next_cursor;
		}
		return { items: out, complete };
	}

	/** 本人の ID。保存はせず、プロセスの中でだけ1時間使い回す。 */
	async me(tally?: Tally): Promise<string> {
		if (this.myId && Date.now() - this.myId.at < ME_TTL_MS) return this.myId.id;
		const r = (await this.get('/users/me/', [], true, tally)) as { id?: string };
		if (!r?.id) throw new SourceError('plane', 'Plane のユーザー情報を取得できませんでした。');
		this.myId = { id: r.id, at: Date.now() };
		return r.id;
	}

	/**
	 * 作業時間の記録。有償版だけにある。
	 *
	 * **使えるかどうかは接続ごとに1回だけ確かめる。** 同時に何本走っていても確かめるのは1本で、
	 * 残りはその結果を待つ（前は最初の3本が同時に 404 を踏んでいた）。
	 * 無いと分かったら、その接続では24時間呼ばない（生成をまたいでも）。
	 */
	private async worklogsOf(base: string, tally?: Tally): Promise<Stamp[]> {
		for (;;) {
			const { state, at } = this.worklogs;
			if (state === 'no' && Date.now() - at < WORKLOG_RECHECK_MS) return [];
			if (state === 'yes') {
				const r = await this.get(`${base}/worklogs/`, WORKLOG_UNAVAILABLE, false, tally);
				// 一度取れた接続で1件だけ 404 / 403 になっても（消えた・権限が違う）、他の項目は見続ける
				return asStamps(r);
			}
			if (this.probing) {
				await this.probing;
				continue;
			}
			let done!: () => void;
			this.probing = new Promise<void>((r) => (done = r));
			try {
				const r = await this.get(`${base}/worklogs/`, WORKLOG_UNAVAILABLE, false, tally);
				this.worklogs = { state: isMissing(r) ? 'no' : 'yes', at: Date.now() };
				return asStamps(r);
			} finally {
				this.probing = null;
				done();
			}
		}
	}

	/** 覚えている分で、この期間を欠けなく出せるか。 */
	reusable(t: Target, afterMs: number, beforeMs: number): Cached | null {
		const c = this.cache.get(t.itemId);
		if (!c || c.fromMs > afterMs) return null;
		// 取ったときより前に終わる期間は、あとから操作が増えても期間の中には入らない
		// （操作の時刻はサーバーが付ける）。作業項目が更新されていても使える
		if (beforeMs <= c.fetchedMs - CLOCK_MARGIN_MS) return c;
		// 今を含む期間は、更新が無く、取ってから間もないときだけ
		if (c.updatedMs === t.updatedMs && Date.now() - c.fetchedMs < FRESH_MS) return c;
		return null;
	}

	/**
	 * 作業項目の活動・コメント・作業時間から、自分の操作の時刻を取って覚える。
	 * 同じ作業項目を取りに行っている最中（裏で続いている前の生成など）なら、それを待つ。
	 *
	 * **期間の前で打ち切れるのは、2ページ目からだけ。** 1ページ1000件なので、ほとんどの作業項目は
	 * 1回で始めから全部が返る。そのときは期間の外の操作も覚えておき（fromMs = -Infinity）、
	 * 別の月を作るときにも使い回す。前は期間の前の操作を捨てていたので、10月を取ったあとに9月を作ると、
	 * 重なる作業項目も全部取り直していた（本番 2026-11-21: 9月 60件のうち使い回し0件・132回）。
	 */
	async load(ws: string, t: Target, afterMs: number, myId: string, tally?: Tally): Promise<Cached> {
		const running = this.pending.get(t.itemId);
		if (running) {
			if (running.fromMs <= afterMs) return running.job;
			// 短い期間で取りに行っている最中でも、終わってみれば始めから全部が取れていることが多い
			const c = await running.job.catch(() => null);
			if (c && c.fromMs <= afterMs) return c;
			const again = this.pending.get(t.itemId);
			if (again && again.fromMs <= afterMs) return again.job;
		}

		const job = (async () => {
			const fetchedMs = Date.now();
			const base = `${ws}/projects/${t.projectId}/${this.itemsPath}/${t.itemId}`;
			const older = (page: Stamp[]) => ms(page[page.length - 1]?.created_at) < afterMs;
			const [activities, comments, logs] = await Promise.all([
				// 状態の変化・項目の編集・作成。本文に当たる値（old_value / new_value）は頼まない
				this.collect<Stamp>(`${base}/activities/?order_by=-created_at&fields=actor,created_at`, {
					stop: older,
					tally
				}),
				// コメント。本文は頼まない。サーバーは常に新しい順で返すが、並びが変わっても欠けないよう明示する
				this.collect<Stamp>(`${base}/comments/?order_by=-created_at&fields=actor,created_by,created_at`, {
					stop: older,
					tally
				}),
				this.worklogsOf(base, tally)
			]);

			const complete = !isMissing(activities) && activities.complete && !isMissing(comments) && comments.complete;
			const fromMs = complete ? Number.NEGATIVE_INFINITY : afterMs;
			const mine: number[] = [];
			for (const s of [...itemsOf(activities), ...itemsOf(comments), ...logs]) {
				if ((s.logged_by ?? s.actor ?? s.created_by) !== myId) continue;
				const at = ms(s.created_at);
				if (Number.isFinite(at) && at >= fromMs) mine.push(at);
			}
			const entry: Cached = { updatedMs: t.updatedMs, fromMs, fetchedMs, mine };
			this.cache.delete(t.itemId);
			this.cache.set(t.itemId, entry);
			// 古く覚えたものから捨てる（Map は入れた順に並ぶ）
			while (this.cache.size > MAX_CACHED_ITEMS) {
				this.cache.delete(this.cache.keys().next().value!);
			}
			return entry;
		})();

		this.pending.set(t.itemId, { fromMs: afterMs, job });
		job
			.finally(() => {
				if (this.pending.get(t.itemId)?.job === job) this.pending.delete(t.itemId);
			})
			.catch(() => {});
		return job;
	}
}

const asStamps = (r: unknown): Stamp[] =>
	isMissing(r) ? [] : Array.isArray(r) ? r : ((r as Page<Stamp>)?.results ?? []);

const clients = new Map<string, PlaneClient>();
const limiters = new Map<string, RateLimiter>();

/** 接続ごとの PlaneClient。キーや URL が変わったら作り直す（覚えたものも捨てる）。 */
function clientFor(conn: PlaneConn): PlaneClient {
	const keyHash = createHash('sha256').update(conn.secret).digest('hex');
	const limiterKey = `${conn.meta.baseUrl}\n${keyHash}`;
	const id = `${conn.id}\n${limiterKey}`;
	let c = clients.get(id);
	if (!c) {
		let limiter = limiters.get(limiterKey);
		if (!limiter) {
			limiter = new RateLimiter();
			limiters.set(limiterKey, limiter);
		}
		for (const k of clients.keys()) if (k.startsWith(`${conn.id}\n`)) clients.delete(k);
		c = new PlaneClient(conn.meta.baseUrl, conn.secret, limiter);
		clients.set(id, c);
	}
	return c;
}

/** 覚えたものを全部捨てる。試験用。 */
export function resetPlaneState() {
	clients.clear();
	limiters.clear();
}

/** 呼んだ回数（試験用）。 */
export function planeCalls(conn: PlaneConn): number {
	return clientFor(conn).calls;
}

export const workspacePath = (workspace: string) => `/workspaces/${encodeURIComponent(workspace)}`;

/** 1接続の進み具合。時間切れのときは途中のまま読む。 */
interface Progress {
	/** 見る作業項目の数。一覧を読み終えるまで null */
	total: number | null;
	done: number;
	events: SourceEvent[];
}

/**
 * 1. 自分が作成者 / 担当者の作業項目を集める。
 *    更新が新しい順に読み、期間より前に更新が止まったものが出たらそのプロジェクトは打ち切る。
 *    （公開 API には updated_at や担当者の絞り込みが無い。filters / pql は 400 になる）
 *
 * プロジェクトごとの一覧は並べて投げる（前は1つずつで、プロジェクトの数だけ往復を待っていた）。
 */
async function listTargets(
	client: PlaneClient,
	ws: string,
	scope: string[],
	myId: string,
	afterMs: number,
	beforeMs: number,
	tally: Tally
): Promise<Target[]> {
	const wanted = new Set(scope.map((p) => p.toUpperCase()));
	const projects = itemsOf(
		await client.collect<Project>(`${ws}/projects/?fields=id,identifier,name,archived_at,is_member`, {
			priority: true,
			tally
		})
	).filter(
		(p) =>
			p.id &&
			!p.archived_at &&
			// 参加していない公開プロジェクトの作業項目は 403 になるだけなので、呼ばない
			p.is_member !== false &&
			(wanted.size === 0 || wanted.has((p.identifier ?? '').toUpperCase()))
	);

	const itemFields = 'id,name,sequence_id,created_at,updated_at,created_by,assignees';
	const lists = await Promise.all(
		projects.map(async (p) => {
			// 参加していても権限の変わり目などで 403 になることはある。そこは飛ばす
			const list = async () =>
				client.collect<WorkItem>(
					`${ws}/projects/${p.id}/${client.itemsPath}/?order_by=-updated_at&fields=${itemFields}`,
					{
						stop: (page) => ms(page[page.length - 1]?.updated_at) < afterMs,
						optional: [403, 404],
						priority: true,
						tally
					}
				);
			let items = await list();
			if (isMissing(items) && items.missing === 404 && client.itemsPath === 'work-items') {
				client.itemsPath = 'issues';
				items = await list();
			}
			return { p, items: itemsOf(items) };
		})
	);

	const targets: Target[] = [];
	for (const { p, items } of lists) {
		for (const it of items) {
			if (!it.id) continue;
			const updated = ms(it.updated_at);
			// 期間のあとに作られたものに期間内の活動は無い
			if (!(updated >= afterMs) || ms(it.created_at) > beforeMs) continue;
			const assignees = (it.assignees ?? []).map((a) => (typeof a === 'string' ? a : a?.id));
			if (it.created_by !== myId && !assignees.includes(myId)) continue;

			const key = p.identifier && it.sequence_id != null ? `${p.identifier}-${it.sequence_id}` : '';
			const name = cleanLabel(it.name);
			targets.push({
				projectId: p.id!,
				itemId: it.id,
				updatedMs: updated,
				label: [key, name].filter(Boolean).join(': ') || undefined,
				// 作業項目が作業の単位。プロジェクト名は粗すぎて「その日なにをしたか」にならない
				group: name ?? cleanLabel(p.name)
			});
		}
	}
	return targets;
}

async function fetchConnection(conn: PlaneConn, range: DateRange, progress: Progress) {
	const t0 = Date.now();
	const { workspace, projects: scope } = conn.meta;
	const client = clientFor(conn);
	const tally = new Tally();
	const waited0 = client.limiter.waitedMs;
	const ws = workspacePath(workspace);

	const afterMs = Date.parse(`${addDays(range.start, -2)}T00:00:00Z`);
	const beforeMs = Date.parse(`${addDays(range.end, 2)}T23:59:59Z`);

	// 本人の ID とプロジェクトの一覧は関係しないが、作業項目の一覧は本人の ID で絞るので、ここで待つ
	const myId = await client.me(tally);

	// 同じ期間の一覧を読み終えたばかりか、その一覧で始めた取得がまだ続いていれば、それを使う
	const listKey = `${afterMs}\n${beforeMs}\n${myId}\n${scope.join(',')}`;
	let list = client.lists.get(listKey);
	let reusedList = true;
	if (!list || !listFresh(list)) {
		reusedList = false;
		const entry: ListCache = {
			targets: listTargets(client, ws, scope, myId, afterMs, beforeMs, tally),
			at: Number.POSITIVE_INFINITY,
			running: true,
			startedAt: Date.now()
		};
		list = entry;
		for (const [k, v] of client.lists) {
			if (!listFresh(v)) client.lists.delete(k);
		}
		client.lists.set(listKey, entry);
		entry.targets.then(
			() => (entry.at = Date.now()),
			() => client.lists.get(listKey) === entry && client.lists.delete(listKey)
		);
	}
	const mine = list;
	try {
		const targets = [...(await mine.targets)];
		const listedMs = Date.now() - t0;

		// 上限を超えたら、期間に近い（更新が古い）ものから見る。
		// 新しい順に残すと、過去の月を作るときに最近触ったものだけで枠が埋まる。
		targets.sort((a, b) => a.updatedMs - b.updatedMs);
		const picked = targets.slice(0, MAX_ITEMS);
		if (targets.length > MAX_ITEMS) {
			// 黙って欠けると、過小な集計の原因を後から追えない。URL や件名は出さず件数だけ残す
			console.warn(`[plane] 作業項目 ${targets.length} 件のうち ${MAX_ITEMS} 件だけを見た`);
		}
		progress.total = picked.length;

		const emit = (t: Target, c: Cached) => {
			for (const at of c.mine) {
				if (at < afterMs || at > beforeMs) continue;
				progress.events.push({ ts: Math.floor(at / 1000), label: t.label, group: t.group });
			}
			progress.done++;
		};

		// 2. 覚えている分を先に出し、残りだけを取りに行く
		const rest: Target[] = [];
		for (const t of picked) {
			const c = client.reusable(t, afterMs, beforeMs);
			if (c) emit(t, c);
			else rest.push(t);
		}
		const reused = picked.length - rest.length;
		await mapLimit(rest, CONCURRENCY, async (t) => emit(t, await client.load(ws, t, afterMs, myId, tally)));

		console.log(
			`[plane] ${range.start}..${range.end} 作業項目 ${picked.length} 件（使い回し ${reused} 件` +
				`${reusedList ? '・一覧も' : ''}） 呼び出し ${tally}` +
				` 上限待ち ${((client.limiter.waitedMs - waited0) / 1000).toFixed(1)}s` +
				` 一覧まで ${(listedMs / 1000).toFixed(1)}s 全体 ${((Date.now() - t0) / 1000).toFixed(1)}s`
		);
	} finally {
		// 途中で失敗しても、この一覧を「取得が続いている」ままにしない（TTL で切れるようにする）
		if (!reusedList) {
			mine.running = false;
			mine.at = Date.now();
		}
	}
}

export interface PlaneFetch {
	events: SourceEvent[];
	/** 時間切れで途中までのとき、見終えた作業項目の数と全体。全部取れたら null */
	pending: { done: number; total: number } | null;
}

/**
 * 接続ごとに取る。`deadlineMs` を過ぎたら、そこまでに取れた分を返す。
 *
 * **時間切れでも取得は止めない。** 裏で続けて覚えておき、次に開いたときに使う。
 * 止めてしまうと、何度開いても同じところまでしか進まない。
 */
export async function fetchPlaneConnections(
	conns: PlaneConn[],
	range: DateRange,
	deadlineMs = DEADLINE_MS
): Promise<PlaneFetch> {
	const runs = conns.map((conn) => {
		const progress: Progress = { total: null, done: 0, events: [] };
		return { progress, job: fetchConnection(conn, range, progress) };
	});
	const all = Promise.all(runs.map((r) => r.job));

	let timer: ReturnType<typeof setTimeout> | undefined;
	const timedOut = await Promise.race([
		all.then(() => false),
		new Promise<boolean>((r) => (timer = setTimeout(() => r(true), deadlineMs)))
	]).finally(() => clearTimeout(timer));

	const events = runs.flatMap((r) => r.progress.events).sort(byTs);
	if (!timedOut) return { events, pending: null };

	const done = runs.reduce((a, r) => a + r.progress.done, 0);
	const total = runs.reduce((a, r) => a + (r.progress.total ?? 0), 0);
	console.log(`[plane] 時間切れ: 作業項目 ${total} 件中 ${done} 件で返した（残りは裏で取得を続ける）`);
	all.then(
		() => console.log('[plane] 裏の取得が終わった'),
		(e) => console.warn('[plane] 裏の取得が失敗した:', e instanceof Error ? e.message : e)
	);
	return { events, pending: { done, total } };
}
