import { generateKeyPairSync } from 'node:crypto';
import { GITHUB_INSTALL_STATE_COOKIE } from '../src/lib/server/github-app-state';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

/**
 * E2E は実際のサーバーを起動して HTTP で叩く。
 * ブラウザを立てない理由: この画面はほぼプレーンなフォームで、クライアント JS は
 * クリップボードとダウンロードだけ。ブラウザを持ち込むコストに見合わない。
 */

export const SLACK_USER_ID = 'U_E2E';
export const SLACK_TEAM = 'E2E ワークスペース';

export type Route = (req: Request, path: string, url: URL) => Response | Promise<Response> | null;

/**
 * 汎用のスタブサーバー。routes を順に試して最初に返したものを使う。
 * 未処理のパスは 501 とパスを返すので、テストが落ちたときに何を叩いたか分かる。
 */
export function startStub(name: string, ...routes: Route[]) {
	const server = Bun.serve({
		port: 0,
		// 既定の10秒だと、遅らせた応答（startPlaneStub の slowMs）をスタブ自身が切ってしまう
		idleTimeout: 60,
		fetch(req) {
			const url = new URL(req.url);
			for (const route of routes) {
				const res = route(req, url.pathname, url);
				if (res) return res;
			}
			return new Response(`${name} stub: unhandled ${req.method} ${url.pathname}`, {
				status: 501
			});
		}
	});

	return {
		url: `http://127.0.0.1:${server.port}`,
		close: () => server.stop(true)
	};
}

/** Slack API のスタブ。auth.test と search.messages だけ返す。 */
export interface SlackWorkspaceStub {
	token: string;
	teamId: string;
	teamName: string;
	timestamps: number[];
	/**
	 * 投稿先を index ごとに差し替える。既定は公開チャンネル。
	 * **本物が返す形に合わせること** — DM の name は相手のユーザー ID が入る。
	 */
	channels?: (Record<string, unknown> | undefined)[];
}

/**
 * トークンごとに別のワークスペースを返す。
 * 掛け持ち（複数ワークスペース）の検証に要るので、トークンで出し分けている。
 */
export function startSlackStub(
	timestamps: number[],
	pages = 1,
	extras: SlackWorkspaceStub[] = [],
	channels?: SlackWorkspaceStub['channels']
) {
	const workspaces: SlackWorkspaceStub[] = [
		{ token: 'DEFAULT', teamId: 'T_E2E', teamName: SLACK_TEAM, timestamps, channels },
		...extras
	];
	const pick = (req: Request) => {
		const token = (req.headers.get('authorization') ?? '').replace(/^Bearer /, '');
		return workspaces.find((w) => w.token === token) ?? workspaces[0];
	};

	const stub = startStub('slack', (req, path) => {
		const ws = pick(req);
		if (path === '/auth.test') {
			return Response.json({
				ok: true,
				user_id: SLACK_USER_ID,
				team: ws.teamName,
				team_id: ws.teamId
			});
		}
		// OAuth 配布の認可コード交換。本物と同じく authed_user 側にユーザートークンが入る
		if (path === '/oauth.v2.access') {
			return Response.json({
				ok: true,
				authed_user: { id: SLACK_USER_ID, access_token: 'xoxp-e2e', token_type: 'user' },
				team: { id: 'T_E2E' }
			});
		}
		if (path === '/search.messages') {
			return Response.json({
				ok: true,
				messages: {
					matches: ws.timestamps.map((ts, i) => ({
						ts: `${ts}.000000`,
						user: SLACK_USER_ID,
						channel: ws.channels?.[i] ?? { name: 'e2e-general' }
					})),
					paging: { pages }
				}
			});
		}
		return Response.json({ ok: false, error: `stub_unhandled${path}` });
	});

	return { url: `${stub.url}/`, close: stub.close };
}

export interface App {
	origin: string;
	dbPath: string;
	close: () => void;
}

/** vite dev でアプリを起動する。テストログイン経路が dev ビルドでしか開かないため。 */
export async function startApp(extraEnv: Record<string, string>): Promise<App> {
	const dir = mkdtempSync(join(tmpdir(), 'worklog-e2e-'));
	const dbPath = join(dir, 'worklog.db');
	// SvelteKit の生成物もアプリごとに分ける (vite.config.ts の outDir)。
	// 共有すると、後から立てたアプリの環境変数で先のアプリが動き出す。
	// node_modules を辿れるよう、置き場はプロジェクトの中に置く。
	const outDir = join('.svelte-kit-e2e', basename(dir));

	// ポートは vite に選ばせる（既定 3000 が埋まっていれば自動で繰り上がる）。
	// 固定ポートにすると、複数のアプリを同時に立てるテストで衝突する。
	// --bypass-lock: Vite 8.4 から、同じプロジェクトの dev がもう動いていると 2 つ目は
	// 「Found another Vite dev process ... at http://localhost:<port>」と言って終わる (vitejs/vite#23624)。
	// ここではわざと何本も立てるので外す。外さないと、その文言の localhost:<port> を
	// 下でポートとして読み、先に立てた別のアプリに繋いでしまう。
	const proc = Bun.spawn(
		['bun', '--bun', 'node_modules/vite/bin/vite.js', 'dev', '--bypass-lock'],
		{
			env: {
				...process.env,
				DATABASE_PATH: dbPath,
				GITHUB_CLIENT_ID: 'e2e-client-id',
				GITHUB_CLIENT_SECRET: 'e2e-client-secret',
				// **開発者の .env に結果を左右させない。**
				// 開発コンテナは .env を読み、子プロセスに process.env ごと渡るので、
				// 空にしておかないと「未設定のときの挙動」を検証しているつもりで
				// 本物の資格情報が効いてしまう（実際に、通知が本物のチャンネルに流れ、
				// 「導線を出さない」テストが手元でだけ落ちた）。
				// 必要なテストは extraEnv でスタブの値を渡すこと。
				MATTERMOST_WEBHOOK_URL: '',
				ENFORCE_PLAN_LIMITS: '',
				GOOGLE_LOGIN_CLIENT_ID: '',
				GOOGLE_LOGIN_SECRET: '',
				GOOGLE_CLIENT_ID: '',
				GOOGLE_CLIENT_SECRET: '',
				JIRA_CLIENT_ID: '',
				JIRA_CLIENT_SECRET: '',
				SLACK_CLIENT_ID: '',
				SLACK_CLIENT_SECRET: '',
				SVELTEKIT_OUT_DIR: outDir,
				...extraEnv
			},
			stdout: 'pipe',
			stderr: 'pipe'
		}
	);

	// 起動に失敗したときに原因が分かるよう、出力を溜めておく
	const logs: string[] = [];
	const drain = async (stream: ReadableStream<Uint8Array> | undefined) => {
		if (!stream) return;
		for await (const chunk of stream) logs.push(new TextDecoder().decode(chunk));
	};
	void drain(proc.stdout as ReadableStream<Uint8Array>);
	void drain(proc.stderr as ReadableStream<Uint8Array>);

	// vite が実際に使ったポートを出力から読む
	const deadline = Date.now() + 150_000;
	let port = 0;
	while (!port) {
		if (Date.now() > deadline || proc.killed) {
			proc.kill();
			throw new Error(`vite が起動しませんでした\n${logs.join('')}`);
		}
		// GitHub Actions では vite が色を付ける (localhost:\e[1m3000)。色を落としてから読む
		port = Number(
			Bun.stripANSI(logs.join('')).match(/localhost:(\d+)/)?.[1] ?? 0
		);
		if (!port) await Bun.sleep(200);
	}

	const origin = `http://127.0.0.1:${port}`;
	for (;;) {
		if (Date.now() > deadline || proc.killed) {
			proc.kill();
			throw new Error(`アプリが応答しませんでした (${origin})\n${logs.join('')}`);
		}
		try {
			const res = await fetch(`${origin}/healthz`);
			if (res.ok) break;
		} catch {
			// まだ立ち上がっていない
		}
		await Bun.sleep(200);
	}

	return {
		origin,
		dbPath,
		close: () => {
			proc.kill();
			rmSync(dir, { recursive: true, force: true });
			rmSync(outDir, { recursive: true, force: true });
		}
	};
}

/** Cookie を保持して HTML を返すだけの最小クライアント。 */
/** Location はサーバーによって絶対 URL / 相対パスが混ざるので、パスに正規化して比べる。 */
const toPath = (location: string | null, origin: string) =>
	location === null ? null : location.startsWith(origin) ? location.slice(origin.length) || '/' : location;

export class Client {
	private cookies = new Map<string, string>();

	/**
	 * 稼働表の集計を待ってから HTML を受け取る（x-worklog-sync）。
	 * 既定のブラウザ向けはストリーミングで、表は後から script で届くので、
	 * HTML の表を読む検証はこの経路で行う。ストリーミング自体の検証だけ false にする。
	 */
	sync = true;

	constructor(readonly origin: string) {}

	private absorb(res: Response) {
		for (const raw of res.headers.getSetCookie()) {
			const [pair] = raw.split(';');
			const idx = pair.indexOf('=');
			const name = pair.slice(0, idx).trim();
			const value = pair.slice(idx + 1).trim();
			if (value === '') this.cookies.delete(name);
			else this.cookies.set(name, value);
		}
	}

	/** テストから state などの値を照合するために読む。 */
	cookie(name: string): string | null {
		return this.cookies.get(name) ?? null;
	}

	private header(): Record<string, string> {
		// Accept を省くと */* になり、SvelteKit がフォームアクションの結果を
		// JSON(devalue) で返してしまう。JS を切ったブラウザと同じ挙動にするため明示する。
		const h: Record<string, string> = { Accept: 'text/html' };
		if (this.sync) h['x-worklog-sync'] = '1';
		if (this.cookies.size > 0) {
			h.Cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
		}
		return h;
	}

	async get(path: string): Promise<{ status: number; location: string | null; html: string }> {
		const res = await fetch(this.origin + path, {
			headers: this.header(),
			redirect: 'manual'
		});
		this.absorb(res);
		return {
			status: res.status,
			location: toPath(res.headers.get('location'), this.origin),
			html: await res.text()
		};
	}

	async post(
		path: string,
		fields: Record<string, string> = {}
	): Promise<{ status: number; location: string | null; html: string }> {
		const res = await fetch(this.origin + path, {
			method: 'POST',
			headers: {
				...this.header(),
				Origin: this.origin, // SvelteKit の CSRF チェックを通すため
				'Content-Type': 'application/x-www-form-urlencoded'
			},
			body: new URLSearchParams(fields),
			redirect: 'manual'
		});
		this.absorb(res);
		return {
			status: res.status,
			location: toPath(res.headers.get('location'), this.origin),
			html: await res.text()
		};
	}
}

/** <tbody> の行をセルの文字列配列にして返す。 */
export function tableRows(html: string): string[][] {
	const body = html.match(/<tbody[^>]*>([\s\S]*?)<\/tbody>/)?.[1] ?? '';
	return body
		.split('<tr')
		.slice(1)
		.map((row) =>
			[...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) =>
				m[1].replace(/<[^>]+>/g, '').trim()
			)
		);
}

/** タグを落とした本文。文言の確認に使う。 */
export function text(html: string): string {
	return html
		.replace(/<script[\s\S]*?<\/script>/g, ' ')
		.replace(/<[^>]+>/g, ' ')
		.replace(/\s+/g, ' ');
}


// ---------- Stripe ----------

export const STRIPE_CUSTOMER = 'cus_e2e';
export const STRIPE_SUBSCRIPTION = 'sub_e2e';

export interface StripeSubscriptionState {
	status: string;
	cancelAtPeriodEnd?: boolean;
	/**
	 * 実際の Stripe は、請求ポータルからの期末解約で cancel_at_period_end を立てず
	 * cancel_at に日時を入れてくる。その形も再現できるようにしておく。
	 */
	cancelAt?: number;
	currentPeriodEnd?: number;
	userId?: string;
}

/** applySubscription が読む形の subscription オブジェクト。 */
export function stripeSubscription(state: StripeSubscriptionState) {
	return {
		id: STRIPE_SUBSCRIPTION,
		object: 'subscription',
		status: state.status,
		customer: STRIPE_CUSTOMER,
		cancel_at_period_end: state.cancelAtPeriodEnd ?? false,
		cancel_at: state.cancelAt ?? null,
		metadata: state.userId ? { worklog_user_id: state.userId } : {},
		items: {
			object: 'list',
			data: [{ id: 'si_e2e', current_period_end: state.currentPeriodEnd ?? 1800000000 }]
		}
	};
}

/**
 * Stripe API のスタブ。Checkout / Portal / Customer / Subscription 取得だけ返す。
 * webhook の署名検証は本物の SDK が行うので、テスト側で署名を作る（ネットワーク不要）。
 */
export function startStripeStub(getSub: () => StripeSubscriptionState, checkoutUrl = 'https://checkout.example/pay') {
	return startStub('stripe', (req, path) => {
		if (path === '/v1/customers') {
			return Response.json({ id: STRIPE_CUSTOMER, object: 'customer' });
		}
		if (path === '/v1/checkout/sessions') {
			return Response.json({ id: 'cs_e2e', object: 'checkout.session', url: checkoutUrl });
		}
		if (path.startsWith('/v1/checkout/sessions/')) {
			return Response.json({
				id: 'cs_e2e',
				object: 'checkout.session',
				subscription: stripeSubscription(getSub())
			});
		}
		if (path.startsWith('/v1/subscriptions/')) {
			return Response.json(stripeSubscription(getSub()));
		}
		if (path === '/v1/billing_portal/sessions') {
			return Response.json({ object: 'billing_portal.session', url: 'https://portal.example/manage' });
		}
		return null;
	});
}

/** Mattermost の incoming webhook。受け取った本文を溜めて検証できるようにする。 */
export function startMattermostStub() {
	const received: Record<string, unknown>[] = [];
	// 一致したときだけ非同期にする。常に Promise を返すと、
	// startStub の「最初に truthy を返したルートを使う」判定を全部のパスで奪ってしまう。
	const server = startStub('mattermost', (req, path) => {
		if (path !== '/hooks/e2e') return null;
		return (async () => {
			received.push((await req.json()) as Record<string, unknown>);
			// Mattermost の incoming webhook は本文 "ok" を返す
			return new Response('ok');
		})() as unknown as Response;
	});
	return {
		...server,
		hookUrl: `${server.url}/hooks/e2e`,
		received: () => received,
		/** 通知は投げっぱなしなので、届くまで少し待つ */
		wait: async (n = 1, timeoutMs = 5000) => {
			const deadline = Date.now() + timeoutMs;
			while (received.length < n && Date.now() < deadline) await Bun.sleep(50);
			return received;
		}
	};
}

// ---------- Slack 以外のソース ----------

/**
 * GitHub App のスタブ。インストールトークンの発行 → リポジトリ一覧 → コミット一覧まで返す。
 * failCommits を立てるとコミット取得だけ 401 にでき、1ソース障害の確認に使える。
 */
export const GITHUB_STUB_REPO = 'e2e-org/worklog';

export function startGithubStub(
	commitDates: (string | [string, string])[],
	failCommits = false
) {
	return startStub('github', (req, path) => {
		if (path.startsWith('/app/installations/') && path.endsWith('/access_tokens')) {
			return Response.json({ token: 'ghs_e2e' });
		}
		if (path === '/installation/repositories') {
			return Response.json({
				total_count: 1,
				repository_selection: 'selected',
				repositories: [{ full_name: GITHUB_STUB_REPO, owner: { login: 'e2e-org' } }]
			});
		}
		if (path === `/repos/${GITHUB_STUB_REPO}/commits`) {
			if (failCommits) return new Response('{"message":"Bad credentials"}', { status: 401 });
			// 通常のコミットは author と committer が同一。rebase したものだけ第2要素を持つ。
			return Response.json(
				commitDates.map((date, i) => ({
					commit: {
						author: { date: Array.isArray(date) ? date[0] : date },
						committer: { date: Array.isArray(date) ? date[1] : date },
						message: `E2E のコミット${i + 1}\n\n本文は表に出さない`
					}
				}))
			);
		}
		return null;
	});
}

/**
 * GitHub App 用の環境変数。JWT を実際に署名するので鍵は本物である必要がある。
 * 生成は 1 回だけにする（2048bit の鍵生成はテストごとに走らせると無駄に遅い）。
 */
let appKey: string | null = null;
export function githubAppEnv(): Record<string, string> {
	appKey ??= generateKeyPairSync('rsa', {
		modulusLength: 2048,
		privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
		publicKeyEncoding: { type: 'spki', format: 'pem' }
	}).privateKey;
	return {
		GITHUB_APP_ID: '424242',
		GITHUB_APP_SLUG: 'worklog-e2e',
		GITHUB_APP_PRIVATE_KEY: appKey
	};
}

/**
 * インストールの往復をテストから再現する。
 * 実際に github.com へ飛ばす代わりに、install が発行した state をそのまま callback へ渡す。
 * （state 検証を素通りさせず、本番と同じ経路を通す）
 */
export async function installGithubApp(c: Client, installationId = '4242') {
	const start = await c.get('/connect/github/install');
	const state = c.cookie(GITHUB_INSTALL_STATE_COOKIE);
	if (!state) throw new Error(`install が state を発行しませんでした (-> ${start.location})`);
	return c.get(
		`/connect/github/callback?state=${encodeURIComponent(state)}&installation_id=${installationId}`
	);
}

/**
 * Jira: myself → 課題検索 → 課題の changelog。
 * 新しい /search/jql が無い環境も再現できるよう、legacy を立てると 404 を返す。
 */
export function startJiraStub(changedAt: string[], legacy = false) {
	return startStub('jira', (req, path, url) => {
		if (path === '/rest/api/3/myself') {
			return Response.json({ accountId: 'acct-e2e', displayName: 'E2E Jira' });
		}
		const issues = {
			issues: [
				{
					key: 'E2E-1',
					fields: { summary: 'ログイン画面の改修', project: { name: 'E2E プロジェクト' } }
				}
			],
			isLast: true
		};
		if (path === '/rest/api/3/search/jql') {
			if (legacy) return new Response('{"message":"gone"}', { status: 410 });
			return Response.json(issues);
		}
		if (path === '/rest/api/3/search') return Response.json(issues);
		if (path === '/rest/api/3/issue/E2E-1') {
			return Response.json({
				changelog: {
					histories: changedAt.map((created) => ({ created, author: { accountId: 'acct-e2e' } }))
				}
			});
		}
		return null;
	});
}

/**
 * Jira の OAuth (3LO)。認可コードの交換 → サイト一覧 → cloudId 経由の API。
 * リフレッシュトークンのローテーション（毎回別の値が返る）も再現する。
 */
export const JIRA_CLOUD_ID = 'cloud-e2e';

export function startJiraOAuthStub(changedAt: string[]) {
	let issued = 0;
	const server = startStub('jira-oauth', (req, path) => {
		if (path === '/oauth/token') {
			issued++;
			return Response.json({
				access_token: `access-${issued}`,
				refresh_token: `refresh-${issued}`,
				expires_in: 3600
			});
		}
		if (path === '/oauth/token/accessible-resources') {
			return Response.json([
				{ id: JIRA_CLOUD_ID, url: 'https://e2e.atlassian.net', name: 'E2E サイト' }
			]);
		}

		const api = `/ex/jira/${JIRA_CLOUD_ID}/rest/api/3`;
		if (path === `${api}/myself`) {
			return Response.json({ accountId: 'acct-e2e', displayName: 'E2E Jira' });
		}
		if (path === `${api}/search/jql`) {
			return Response.json({
				issues: [
					{
						key: 'E2E-1',
						fields: { summary: 'ログイン画面の改修', project: { name: 'E2E プロジェクト' } }
					}
				],
				isLast: true
			});
		}
		if (path === `${api}/issue/E2E-1`) {
			return Response.json({
				changelog: {
					histories: changedAt.map((created) => ({ created, author: { accountId: 'acct-e2e' } }))
				}
			});
		}
		return null;
	});

	return { ...server, issuedTokens: () => issued };
}

/** Backlog: myself と activities。activities は maxId ページングの1ページ目だけ返す。 */
export function startBacklogStub(created: string[]) {
	return startStub('backlog', (req, path) => {
		if (path === '/api/v2/users/myself') return Response.json({ id: 42, name: 'E2E Backlog' });
		if (path.endsWith('/activities')) {
			return Response.json(created.map((c, i) => ({ id: 1000 - i, created: c })));
		}
		return null;
	});
}

/** OpenProject: users/me、work_packages 検索、各 WP の activities。 */
export function startOpenProjectStub(createdAt: string[], userId = 7) {
	let activityCalls = 0;
	const server = startStub('openproject', (req, path) => {
		if (path === '/api/v3/users/me') return Response.json({ id: userId, name: 'E2E OP' });
		if (path === '/api/v3/work_packages') {
			return Response.json({ _embedded: { elements: [{ id: 101 }] }, total: 1, count: 1 });
		}
		if (path === '/api/v3/work_packages/101/activities') {
			activityCalls++;
			// **本物は pageSize と offset を無視して全件返す。**
			// 「返ってきた件数が pageSize 未満なら最後のページ」で判定していたため、
			// 100件を超える work package で無限ループになった（本番で発生）。
			// スタブも同じ振る舞いにして、二度と同じ壊れ方をしないようにする。
			const elements = createdAt.map((c) => ({
				createdAt: c,
				_links: { user: { href: `/api/v3/users/${userId}` } }
			}));
			return Response.json({
				_embedded: { elements },
				total: elements.length,
				count: elements.length
			});
		}
		return null;
	});

	return { ...server, activityCalls: () => activityCalls };
}

/** Plane のスタブが名乗る本人のユーザー ID（UUID）。保存していないことの確認に使う。 */
export const PLANE_ME = '7f1c2a9e-0000-4000-8000-00000000me01';
const PLANE_OTHER = '7f1c2a9e-0000-4000-8000-0000000other';
export const PLANE_WORKSPACE = 'e2e-ws';
export const PLANE_KEY = 'plane_api_e2e';

export interface PlaneStubTimes {
	/** WEB-1（自分が作成者）の活動。自分の分と他人の分 */
	activity: string;
	othersActivity: string;
	/** WEB-1 へのコメント */
	comment: string;
	/** WEB-3（自分が担当者・2ページ目にある）の活動 */
	assignedActivity: string;
	/** WEB-3 の作業時間の記録 */
	worklog: string;
	/** 作業項目の更新時刻（期間内に入れる） */
	updated: string;
}

/**
 * Plane: users/me、プロジェクト一覧、作業項目（カーソルでページ送り）、
 * 活動・コメント・作業時間の記録。**本物の応答の形**（results / next_cursor / next_page_results）に合わせる。
 *
 *   legacy     … /work-items/ が無く /issues/ だけの古い版
 *   worklogs   … false なら Community 版と同じく worklogs が 404
 *   rateLimit  … 最初の応答で残り 0 を返し、リセット前に来た要求には 429 を返す
 *   slowMs     … 活動の一覧をこれだけ遅らせて返す（12秒の打ち切りを越えさせる）
 */
export function startPlaneStub(
	t: PlaneStubTimes,
	opts: { legacy?: boolean; worklogs?: boolean; rateLimit?: boolean; slowMs?: number } = {}
) {
	const { legacy = false, worklogs = true, rateLimit = false, slowMs = 0 } = opts;
	const requests: string[] = [];
	let tooMany = 0;
	let resetAt = 0;
	const ws = `/api/v1/workspaces/${PLANE_WORKSPACE}`;
	const items = legacy ? 'issues' : 'work-items';
	const page = <T>(results: T[], next?: string) =>
		Response.json({
			results,
			next_cursor: next ?? '100:1:0',
			prev_cursor: '',
			next_page_results: Boolean(next),
			prev_page_results: false,
			count: results.length,
			total_pages: 1,
			total_results: results.length
		});

	const server = startStub('plane', (req, path, url) => {
		requests.push(`${path}${url.search}`);
		if (req.headers.get('x-api-key') !== PLANE_KEY) {
			return Response.json({ detail: 'Invalid API key' }, { status: 401 });
		}
		const now = Date.now();
		if (rateLimit && resetAt && now < resetAt) {
			tooMany++;
			return Response.json({ detail: 'throttled' }, { status: 429 });
		}

		const res = (() => {
			if (path === '/api/v1/users/me/') {
				return Response.json({ id: PLANE_ME, display_name: 'E2E Plane', email: 'me@example.com' });
			}
			const notFound = () => Response.json({ error: 'Page not found' }, { status: 404 });
			if (!path.startsWith(`${ws}/`)) return notFound();
			// 古い版には /work-items/ のルートそのものが無い
			if (legacy && path.includes('/work-items/')) return notFound();
			if (path === `${ws}/projects/`) {
				return page([
					{ id: 'proj-web', identifier: 'WEB', name: 'E2E ウェブ', archived_at: null },
					// 公開プロジェクトだが参加していない。作業項目は 403 になる
					{ id: 'proj-pub', identifier: 'PUB', name: '公開', archived_at: null },
					{ id: 'proj-old', identifier: 'OLD', name: '書庫', archived_at: '2020-01-01T00:00:00Z' }
				]);
			}
			if (path === `${ws}/projects/proj-pub/${items}/`) {
				return Response.json({ detail: 'not a member' }, { status: 403 });
			}
			if (path === `${ws}/projects/proj-web/${items}/`) {
				const item = (n: number, name: string, createdBy: string, assignees: string[]) => ({
					id: `wi-${n}`,
					sequence_id: n,
					name,
					created_at: '2020-01-01T00:00:00Z',
					updated_at: t.updated,
					created_by: createdBy,
					assignees
				});
				if (url.searchParams.get('cursor') === 'page-2') {
					return page([item(3, '請求書の出力', PLANE_OTHER, [PLANE_ME])]);
				}
				return page(
					[
						item(1, 'ログイン画面の改修', PLANE_ME, []),
						// 他人の作業項目。活動は見に行かない
						item(2, '他人の作業', PLANE_OTHER, [])
					],
					'page-2'
				);
			}
			const m = path.match(
				new RegExp(`^${ws}/projects/proj-web/${items}/(wi-\\d)/(activities|comments|worklogs)/$`)
			);
			if (m) {
				const [, id, what] = m;
				if (what === 'activities') {
					if (id === 'wi-1') {
						return page([
							{ actor: PLANE_OTHER, created_at: t.othersActivity },
							{ actor: PLANE_ME, created_at: t.activity }
						]);
					}
					if (id === 'wi-3') return page([{ actor: PLANE_ME, created_at: t.assignedActivity }]);
				}
				if (what === 'comments') {
					return page(id === 'wi-1' ? [{ actor: PLANE_ME, created_at: t.comment }] : []);
				}
				if (what === 'worklogs') {
					if (!worklogs) return Response.json({ error: 'Page not found' }, { status: 404 });
					// 本物はページ送りの無い配列で返る
					const log = {
						id: 'wl-1',
						logged_by: PLANE_ME,
						created_by: PLANE_ME,
						created_at: t.worklog,
						duration: 30
					};
					return Response.json(id === 'wi-3' ? [log] : []);
				}
			}
			return null;
		})();
		if (!res) return null;

		if (rateLimit && path === '/api/v1/users/me/' && now >= resetAt) {
			// users/me の応答で枠を使い切ったことにする。リセットは1秒後
			resetAt = Math.ceil((now + 1000) / 1000) * 1000;
			res.headers.set('X-RateLimit-Remaining', '0');
			res.headers.set('X-RateLimit-Reset', String(resetAt / 1000));
		} else {
			res.headers.set('X-RateLimit-Remaining', '50');
			res.headers.set('X-RateLimit-Reset', String(Math.ceil(now / 1000) + 60));
		}
		if (slowMs && path.endsWith('/activities/')) return Bun.sleep(slowMs).then(() => res);
		return res;
	});

	return { ...server, requests: () => requests, tooMany: () => tooMany };
}

/** GitLab: /user と /events。events は渡した ISO 日時を返す。 */
export function startGitlabStub(createdAt: string[]) {
	return startStub('gitlab', (req, path) => {
		if (path === '/api/v4/user') return Response.json({ username: 'e2e-gl' });
		if (path === '/api/v4/events') {
			return Response.json(createdAt.map((c) => ({ created_at: c })));
		}
		return null;
	});
}

/** Redmine: users/current、issues 検索、チケットの journals。 */
export function startRedmineStub(createdOn: string[], userId = 9) {
	return startStub('redmine', (req, path) => {
		if (path === '/users/current.json') {
			return Response.json({ user: { id: userId, login: 'e2e', firstname: '太郎', lastname: '例' } });
		}
		if (path === '/issues.json') return Response.json({ issues: [{ id: 55 }] });
		if (path === '/issues/55.json') {
			return Response.json({
				issue: {
					id: 55,
					journals: createdOn.map((c) => ({ created_on: c, user: { id: userId } }))
				}
			});
		}
		return null;
	});
}

/**
 * Google: OAuth のトークン発行・userinfo・files.list・driveactivity をまとめて受ける。
 *
 * `expired` を true にすると、リフレッシュのときだけ invalid_grant を返す
 * （テストモードで7日たった状態）。
 */
/** ドライブ連携のスタブが名乗る Google アカウントの sub。活動の本人判定に使う。 */
export const GOOGLE_SUB = 'google-sub-1';
/** スタブが返す共有ドライブの ID。 */
export const GOOGLE_SHARED_DRIVE = 'shared-1';

interface StubActivity {
	start: string;
	end?: string;
	mine?: boolean;
	title?: string;
}

export function startGoogleStub(
	activities: StubActivity[],
	opts: { expired?: boolean; shared?: StubActivity[] } = {}
) {
	const sharedActivities = opts.shared ?? [];
	let refreshCount = 0;
	const server = startStub('google', (req, path) => {
		if (path === '/token') {
			return (async () => {
				const form = new URLSearchParams(await req.text());
				if (form.get('grant_type') === 'refresh_token') {
					refreshCount++;
					if (opts.expired) {
						return Response.json({ error: 'invalid_grant' }, { status: 400 });
					}
					// 更新では refresh_token を返さない（Google はローテーションしない）
					return Response.json({ access_token: 'access-refreshed', expires_in: 3600 });
				}
				return Response.json({
					access_token: 'access-1',
					refresh_token: 'refresh-1',
					expires_in: 3600
				});
			})() as unknown as Response;
		}
		if (path === '/v1/userinfo') {
			return Response.json({ sub: GOOGLE_SUB, email: 'drive@example.com' });
		}
		if (path === '/drive/v3/files') {
			// 共有ドライブの ID を拾う経路。driveId のあるファイルを1件だけ返す
			return Response.json({ files: [{ id: 'file-1', driveId: GOOGLE_SHARED_DRIVE }] });
		}
		if (path === '/v2/activity:query') {
			// 階層ごとに違うものを返す。同じものを返すと、マイドライブと共有ドライブで
			// 二重に数えても気づけない
			return (async () => {
				const body = (await req.json()) as { ancestorName?: string };
				const list =
					body.ancestorName === 'items/root'
						? activities
						: body.ancestorName === `items/${GOOGLE_SHARED_DRIVE}`
							? sharedActivities
							: [];
				// **本物は isCurrentUser を返さず personName を返す。** ここを isCurrentUser で
				// 書いていたせいで、実装のバグ（常に0件）をテストが素通りさせた。
				return Response.json({
					activities: list.map((a) => ({
						actors: [
							{
								user: {
									knownUser: {
										personName: a.mine === false ? 'people/someone-else' : `people/${GOOGLE_SUB}`
									}
								}
							}
						],
						targets: [{ driveItem: { title: a.title ?? '設計メモ' } }],
						...(a.end
							? { timeRange: { startTime: a.start, endTime: a.end } }
							: { timestamp: a.start })
					}))
				});
			})() as unknown as Response;
		}
		return null;
	});

	return {
		...server,
		refreshCount: () => refreshCount,
		/** アプリに渡す環境変数。認可・トークン・API を全部このスタブへ向ける。 */
		env: () => ({
			GOOGLE_CLIENT_ID: 'google-client-id',
			GOOGLE_CLIENT_SECRET: 'google-client-secret',
			GOOGLE_AUTH_BASE: server.url,
			GOOGLE_TOKEN_BASE: server.url,
			GOOGLE_USERINFO_BASE: server.url,
			GOOGLE_DRIVE_API_BASE: server.url,
			GOOGLE_DRIVE_ACTIVITY_API_BASE: server.url
		})
	};
}

/**
 * 認可の往復をテストから再現する。
 * install が発行した state をそのまま callback へ渡す（state 検証を素通りさせない）。
 */
/** Slack の OAuth 経路で接続する（install → state 照合 → callback）。 */
export async function connectSlackOAuth(c: Client) {
	const start = await c.get('/connect/slack/install');
	const state = c.cookie('worklog_slack_state');
	if (!state) throw new Error(`install が state を発行しませんでした (-> ${start.location})`);
	return c.get(`/connect/slack/callback?code=e2e-code&state=${encodeURIComponent(state)}`);
}

export async function connectGoogleApp(c: Client) {
	const start = await c.get('/connect/google/install');
	const state = c.cookie('worklog_google_state');
	if (!state) throw new Error(`install が state を発行しませんでした (-> ${start.location})`);
	return c.get(`/connect/google/callback?code=e2e-code&state=${encodeURIComponent(state)}`);
}

/**
 * Google ログイン: トークン交換と userinfo だけのスタブ。
 * ドライブ連携（startGoogleStub）とは別のプロジェクト＝別のスタブにするのが要点で、
 * 実装が資格情報を混同していないことをテスト側からも縛る。
 */
export function startGoogleLoginStub(user: {
	sub: string;
	email: string;
	emailVerified?: boolean;
	name?: string;
}) {
	const server = startStub('google-login', (req, path) => {
		if (path === '/token') {
			return Response.json({ access_token: 'login-access', expires_in: 3600 });
		}
		if (path === '/v1/userinfo') {
			return Response.json({
				sub: user.sub,
				email: user.email,
				email_verified: user.emailVerified !== false,
				name: user.name ?? 'Google ユーザー',
				picture: 'https://example.com/avatar.png'
			});
		}
		return null;
	});

	return {
		...server,
		env: () => ({
			GOOGLE_LOGIN_CLIENT_ID: 'login-client-id',
			GOOGLE_LOGIN_SECRET: 'login-secret',
			GOOGLE_LOGIN_AUTH_BASE: server.url,
			GOOGLE_LOGIN_TOKEN_BASE: server.url,
			GOOGLE_LOGIN_USERINFO_BASE: server.url
		})
	};
}

/** Google ログインの往復。install が発行した state をそのまま callback へ渡す。 */
export async function loginWithGoogle(c: Client) {
	const start = await c.get('/auth/google');
	const state = c.cookie('worklog_google_login_state');
	if (!state) throw new Error(`/auth/google が state を発行しませんでした (-> ${start.location})`);
	return c.get(`/auth/google/callback?code=e2e-code&state=${encodeURIComponent(state)}`);
}
