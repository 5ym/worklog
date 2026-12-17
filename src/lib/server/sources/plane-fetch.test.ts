import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { fetchPlaneConnections, RateLimiter, resetPlaneState, type PlaneConn } from './plane-fetch';

/**
 * Plane の呼ぶ回数。
 *
 * 本番で1か月の稼働表が Plane だけで122秒かかった（作業項目81件 × 活動・コメント、毎分60回の枠）。
 * 何回呼んでいるかをスタブで数え、使い回し・作業時間の記録の打ち切り・ページの大きさが
 * 効いていることを確かめる。
 */

const ME = 'me-1';
const OTHER = 'other-1';
const OCT = { start: '2026-10-01', end: '2026-10-31' };

const conn: PlaneConn = {
	id: 'conn-1',
	secret: 'plane_api_test',
	meta: { baseUrl: 'https://plane.example.test', workspace: 'ws', projects: [] }
};

interface FakeOptions {
	/** 作業項目の数。全部が自分の担当で、10月に更新されている */
	items?: number;
	/** 10月より前に更新が止まった作業項目の数（見なくてよい） */
	staleItems?: number;
	/** これを超える per_page を 400 で断る（古い版） */
	maxPerPage?: number;
	/** 作業時間の記録の応答。404 なら Community 版 */
	worklogStatus?: number;
	/** 活動・コメントの応答を遅らせる（ms） */
	delayMs?: number;
	/** 本人の応答で枠を使い切ったことにし、このミリ秒後にリセットする。それより前の要求は 429 */
	resetInMs?: number;
	/** p1 のほかに参加しているプロジェクトの数（作業項目は無い） */
	extraProjects?: number;
	/** 参加していない公開プロジェクトの数。作業項目の一覧は 403 */
	nonMemberProjects?: number;
	/** 作業項目の一覧の応答を遅らせる（ms） */
	listDelayMs?: number;
}

const realFetch = globalThis.fetch;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 呼ばれた API の種類ごとの回数。 */
let counts: Record<string, number>;

function fakePlane(opts: FakeOptions = {}) {
	const {
		items = 10,
		staleItems = 0,
		maxPerPage = 1000,
		worklogStatus = 404,
		delayMs = 0,
		resetInMs,
		extraProjects = 0,
		nonMemberProjects = 0,
		listDelayMs = 0
	} = opts;
	let resetAt = 0;
	counts = {};
	const bump = (k: string) => (counts[k] = (counts[k] ?? 0) + 1);

	const list = [
		...Array.from({ length: items }, (_, i) => ({
			id: `item-${i}`,
			name: `件名 ${i}`,
			sequence_id: i + 1,
			created_at: '2026-09-01T00:00:00Z',
			// 新しい順に並べて返すので、番号が小さいほど新しい
			updated_at: `2026-10-${String(28 - (i % 20)).padStart(2, '0')}T09:00:00Z`,
			created_by: OTHER,
			assignees: [ME]
		})),
		...Array.from({ length: staleItems }, (_, i) => ({
			id: `stale-${i}`,
			name: `古い ${i}`,
			sequence_id: 1000 + i,
			created_at: '2026-01-01T00:00:00Z',
			updated_at: '2026-08-01T00:00:00Z',
			created_by: ME,
			assignees: []
		}))
	];

	const json = (body: unknown, status = 200) =>
		new Response(JSON.stringify(body), {
			status,
			headers: { 'content-type': 'application/json', 'x-ratelimit-remaining': '55' }
		});

	globalThis.fetch = (async (input: string | URL | Request) => {
		const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input : input.url);
		const p = u.pathname;
		const perPage = Number(u.searchParams.get('per_page') ?? '100');
		if (perPage > maxPerPage) {
			bump('400');
			return json({ error: `Invalid per_page value. Cannot exceed ${maxPerPage}.` }, 400);
		}

		if (resetAt && Date.now() < resetAt) return bump('429'), json({ detail: 'throttled' }, 429);
		if (p === '/api/v1/users/me/') {
			bump('me');
			const res = json({ id: ME });
			if (resetInMs != null) {
				resetAt = Math.ceil((Date.now() + resetInMs) / 1000) * 1000;
				res.headers.set('x-ratelimit-remaining', '0');
				res.headers.set('x-ratelimit-reset', String(resetAt / 1000));
			}
			return res;
		}
		if (p === '/api/v1/workspaces/ws/projects/') {
			bump('projects');
			return json({
				results: [
					// is_member を返さない古い版と同じく、p1 には付けない
					{ id: 'p1', identifier: 'WEB', name: 'Web' },
					...Array.from({ length: extraProjects }, (_, i) => ({
						id: `x${i}`,
						identifier: `X${i}`,
						name: `X${i}`,
						is_member: true
					})),
					...Array.from({ length: nonMemberProjects }, (_, i) => ({
						id: `n${i}`,
						identifier: `N${i}`,
						name: `N${i}`,
						is_member: false
					}))
				],
				next_page_results: false
			});
		}
		const other = p.match(/^\/api\/v1\/workspaces\/ws\/projects\/([xn]\d+)\/work-items\/$/);
		if (other) {
			bump('list');
			if (listDelayMs) await sleep(listDelayMs);
			if (other[1].startsWith('n')) return json({ error: 'forbidden' }, 403);
			return json({ results: [], next_page_results: false });
		}
		if (p === '/api/v1/workspaces/ws/projects/p1/work-items/') {
			bump('list');
			if (listDelayMs) await sleep(listDelayMs);
			const offset = Number((u.searchParams.get('cursor') ?? `${perPage}:0:0`).split(':')[1]);
			const page = list.slice(offset * perPage, (offset + 1) * perPage);
			const more = (offset + 1) * perPage < list.length;
			return json({ results: page, next_page_results: more, next_cursor: `${perPage}:${offset + 1}:0` });
		}
		const m = p.match(/\/work-items\/([^/]+)\/(activities|comments|worklogs)\/$/);
		if (m) {
			const [, id, kind] = m;
			bump(kind);
			if (kind === 'worklogs') {
				if (worklogStatus !== 200) return json({ error: 'Page not found' }, worklogStatus);
				return json([{ logged_by: ME, created_at: '2026-10-15T10:00:00Z' }]);
			}
			if (delayMs) await sleep(delayMs);
			const n = Number(id.split('-')[1]);
			// 自分の操作が1件、他人の操作が1件、期間より前の自分の操作が1件
			return json({
				results: [
					{ actor: ME, created_at: `2026-10-${String(10 + (n % 15)).padStart(2, '0')}T0${kind === 'activities' ? 1 : 2}:00:00Z` },
					{ actor: OTHER, created_at: '2026-10-05T00:00:00Z' },
					{ actor: ME, created_at: '2026-09-01T00:00:00Z' }
				],
				next_page_results: false
			});
		}
		bump('unknown');
		return json({ error: 'Page not found' }, 404);
	}) as typeof fetch;
}

beforeEach(() => resetPlaneState());
afterEach(() => {
	globalThis.fetch = realFetch;
});

const total = () => Object.values(counts).reduce((a, b) => a + b, 0);

describe('Plane の呼ぶ回数', () => {
	it('作業時間の記録が無い版では、同時に走っていても確かめるのは1回だけ', async () => {
		fakePlane({ items: 10 });
		const r = await fetchPlaneConnections([conn], OCT);

		expect(r.pending).toBeNull();
		// 自分の操作（活動1・コメント1）× 10件。他人の操作と期間より前の操作は入らない
		expect(r.events).toHaveLength(20);
		expect(counts.worklogs).toBe(1);
		expect(counts.activities).toBe(10);
		expect(counts.comments).toBe(10);
		// 本人・プロジェクト・一覧（1ページ）・作業時間の確かめ・活動とコメント
		expect(total()).toBe(1 + 1 + 1 + 1 + 20);
	});

	it('2回目の生成は、作業時間の記録も、活動とコメントも呼ばない', async () => {
		fakePlane({ items: 10 });
		const first = await fetchPlaneConnections([conn], OCT);
		counts = {};

		const second = await fetchPlaneConnections([conn], OCT);
		expect(second.events).toEqual(first.events);
		// 本人の ID も、読み終えたばかりの一覧も使い回す。何も呼ばない
		expect(counts).toEqual({});
	});

	it('10月を取ったあとに9月を作ると、重なる作業項目は取り直さない', async () => {
		// 作業項目は全部9月1日に作られ10月に更新されたので、9月の一覧にも出る
		fakePlane({ items: 10 });
		const oct = await fetchPlaneConnections([conn], OCT);
		expect(oct.events).toHaveLength(20);
		counts = {};

		const sep = await fetchPlaneConnections([conn], { start: '2026-09-01', end: '2026-09-30' });
		expect(counts.activities ?? 0).toBe(0);
		expect(counts.comments ?? 0).toBe(0);
		// 9月1日の自分の操作（活動とコメントに1件ずつ）は、10月を取ったときに覚えている
		expect(sep.events).toHaveLength(20);
		expect(sep.pending).toBeNull();
	});

	it('参加していないプロジェクトの作業項目は呼ばない', async () => {
		fakePlane({ items: 3, extraProjects: 1, nonMemberProjects: 4 });
		const r = await fetchPlaneConnections([conn], OCT);
		expect(r.events).toHaveLength(6);
		// p1 と、参加している x0 だけ
		expect(counts.list).toBe(2);
	});

	it('プロジェクトごとの一覧は並べて投げる', async () => {
		fakePlane({ items: 3, extraProjects: 5, listDelayMs: 200 });
		const t0 = Date.now();
		await fetchPlaneConnections([conn], OCT);
		expect(counts.list).toBe(6);
		// 1つずつなら 6 × 200ms。同時は4本までなので2回ぶん
		expect(Date.now() - t0).toBeLessThan(800);
	});

	it('長い期間で取ったものは、その中の短い期間に使い回せる', async () => {
		fakePlane({ items: 10 });
		await fetchPlaneConnections([conn], OCT);
		counts = {};

		const week = await fetchPlaneConnections([conn], { start: '2026-10-20', end: '2026-10-26' });
		expect(counts.activities ?? 0).toBe(0);
		expect(counts.comments ?? 0).toBe(0);
		expect(week.events.length).toBeGreaterThan(0);
		expect(week.events.length).toBeLessThan(20);
	});

	it('同じ期間の生成が並んでも、作業項目ごとの取得は1回ずつ', async () => {
		fakePlane({ items: 10 });
		const [a, b] = await Promise.all([
			fetchPlaneConnections([conn], OCT),
			fetchPlaneConnections([conn], OCT)
		]);
		expect(a.events).toEqual(b.events);
		expect(counts.activities).toBe(10);
		expect(counts.comments).toBe(10);
		expect(counts.worklogs).toBe(1);
	});

	it('期間より前に更新が止まった作業項目は見ない', async () => {
		fakePlane({ items: 5, staleItems: 50 });
		await fetchPlaneConnections([conn], OCT);
		expect(counts.activities).toBe(5);
		expect(counts.comments).toBe(5);
	});

	it('一覧は1ページ1000件で読む（作業項目250件でも1回）', async () => {
		fakePlane({ items: 250 });
		await fetchPlaneConnections([conn], OCT);
		expect(counts.list).toBe(1);
		// 上限（MAX_ITEMS）までしか見ない
		expect(counts.activities).toBe(100);
	});

	it('per_page が 100 までの古い版では、1回断られたら 100 で読み直し、以後は 100 で頼む', async () => {
		fakePlane({ items: 150, maxPerPage: 100 });
		const r = await fetchPlaneConnections([conn], OCT);
		expect(r.events).toHaveLength(200);
		// プロジェクト一覧で1回断られ、そこで落とす。作業項目の一覧は最初から 100 で2ページ
		expect(counts['400']).toBe(1);
		expect(counts.list).toBe(2);
	});

	it('作業時間の記録がある版では、作業項目ごとに取り込む', async () => {
		fakePlane({ items: 3, worklogStatus: 200 });
		const r = await fetchPlaneConnections([conn], OCT);
		expect(counts.worklogs).toBe(3);
		expect(r.events).toHaveLength(9);
	});
});

describe('Plane の時間切れ', () => {
	it('時間内に取れた分だけ返し、残りは裏で取り続けて次の生成で使う', async () => {
		fakePlane({ items: 20, delayMs: 60 });
		const partial = await fetchPlaneConnections([conn], OCT, 100);

		expect(partial.pending).not.toBeNull();
		expect(partial.pending!.total).toBe(20);
		expect(partial.pending!.done).toBeLessThan(20);
		expect(partial.events.length).toBe(partial.pending!.done * 2);

		// 裏の取得が終わるのを待つ（4本並びで 20件 × 60ms ÷ 4 ≒ 300ms）
		await sleep(800);
		counts = {};
		const full = await fetchPlaneConnections([conn], OCT, 5_000);
		expect(full.pending).toBeNull();
		expect(full.events).toHaveLength(40);
		expect(counts.activities ?? 0).toBe(0);
	});
});

describe('Plane のレート制限', () => {
	it('残りが 0 なら、Reset が窓より早いときは Reset まで待って続ける（429 を踏まない）', async () => {
		fakePlane({ items: 3, resetInMs: 500 });
		const t0 = Date.now();
		const r = await fetchPlaneConnections([conn], OCT);
		expect(r.pending).toBeNull();
		expect(r.events).toHaveLength(6);
		expect(counts['429'] ?? 0).toBe(0);
		// 窓（60秒）の終わりまでは待たない
		expect(Date.now() - t0).toBeLessThan(5_000);
	});
});

describe('RateLimiter', () => {
	const full = () =>
		new Response('{}', {
			headers: {
				'x-ratelimit-remaining': '0',
				'x-ratelimit-reset': String(Math.ceil(Date.now() / 1000) + 60)
			}
		});

	it('枠を使い切ったら、同時に待つ数本でも窓が空いた分しか送らない', async () => {
		// 窓を 300ms にした Plane。毎回「残り 0」と答える
		const window = 300;
		const limiter = new RateLimiter(window);
		const sent: number[] = [];
		const call = async () => {
			// 一覧（priority）は残りの最後の1つまで使える。窓の数え方だけを見る
			await limiter.acquire(true);
			sent.push(Date.now());
			limiter.release(full(), true);
		};

		await call();
		await Promise.all([call(), call(), call(), call()]);

		expect(sent).toHaveLength(5);
		// どの2本も窓の長さ以上あく（窓の中に1本だけ）
		for (let i = 1; i < sent.length; i++) {
			expect(sent[i] - sent[i - 1]).toBeGreaterThanOrEqual(window - 5);
		}
	}, 15_000);

	it('裏の取得は最後の数回ぶんを残し、同時の数を使い切っていても一覧はそこを待たずに通る', async () => {
		const limiter = new RateLimiter();
		const left = (n: number) =>
			new Response('{}', {
				headers: {
					'x-ratelimit-remaining': String(n),
					'x-ratelimit-reset': String(Math.ceil(Date.now() / 1000) + 60)
				}
			});
		// 裏の取得が窓を使い、残りが3になった
		await limiter.acquire(false);
		limiter.release(left(3), false);

		// 裏の取得が同時の数（4本）をそろって握ったまま、枠を待って眠る
		let background = 0;
		const bg = Array.from({ length: 4 }, () => limiter.acquire(false).then(() => background++));
		await new Promise((r) => setTimeout(r, 20));

		const t0 = Date.now();
		await limiter.acquire(true);
		expect(Date.now() - t0).toBeLessThan(100);
		await new Promise((r) => setTimeout(r, 50));
		expect(background).toBe(0);

		// 枠が戻ったら（応答のヘッダ）、裏の取得も続く
		limiter.release(left(10), true);
		await Promise.all(bg);
		expect(background).toBe(4);
	});
});
