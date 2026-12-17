import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { startApp, startStub, type App } from './helpers';

/**
 * ブラウザのエラーの受け口。
 *
 * これまでクライアント側は完全に無音だった。ここで見るのは3つ。
 *  - 自分のコードのエラーは Mattermost まで届く
 *  - ノイズ（拡張機能・cross-origin・遷移で切れた fetch）は届かない
 *  - **何を投げられても 500 にならず、秘密も個人も載らない**
 */

let app: App;
let posted: unknown[] = [];
let hook: ReturnType<typeof startStub>;

/** Mattermost の incoming webhook のふり。届いた本文をためる。 */
const startHook = () =>
	startStub('mattermost', (req, path) => {
		if (path !== '/hook') return null;
		return (async () => {
			posted.push(await req.json());
			return new Response('ok');
		})() as unknown as Response;
	});

beforeAll(async () => {
	hook = startHook();
	app = await startApp({ MATTERMOST_WEBHOOK_URL: `${hook.url}/hook` });
}, 150_000);

afterAll(() => {
	app?.close();
	hook?.close();
});

const send = (body: unknown, headers: Record<string, string> = {}) =>
	fetch(`${app.origin}/api/client-error`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', origin: app.origin, ...headers },
		body: typeof body === 'string' ? body : JSON.stringify(body)
	});

/** 通知は投げっぱなしなので、届くまで少し待つ。 */
async function waitForPost(n: number, ms = 3000): Promise<void> {
	const until = Date.now() + ms;
	while (Date.now() < until && errors().length < n) await new Promise((r) => setTimeout(r, 25));
}

/** 到達率のダイジェストも同じ webhook に来るので、ブラウザのエラーだけを見る。 */
const errors = () => posted.filter((p) => JSON.stringify(p).includes('ブラウザのエラー'));
const flat = () => JSON.stringify(errors());

describe('ブラウザのエラーを受け取る', () => {
	it('自分のコードのエラーは通知まで届き、画面と種別が分かる', async () => {
		const res = await send({
			message: 'TypeError: c.connect is not a function',
			stack: 'at /_app/immutable/nodes/3.js:12:5',
			path: '/connect',
			kind: 'render',
			ua: 'Mozilla/5.0 (X11)'
		});
		expect(res.status).toBe(204);

		await waitForPost(1);
		expect(errors()).toHaveLength(1);
		const body = flat();
		expect(body).toContain('ブラウザのエラー');
		expect(body).toContain('c.connect is not a function');
		expect(body).toContain('/connect');
		expect(body).toContain('render');
		expect(body).toContain('未ログイン');

		// ブラウザのスタックだけを出す。Error に包むとサーバー側のスタックが積まれ、
		// しかも文言が二重に出てしまう（実際にそうなっていた）
		expect(body).not.toContain('+server.ts');
		expect(body.split('c.connect is not a function')).toHaveLength(2);
	});

	it('ノイズは通知しない（拡張機能・cross-origin・遷移で切れた読み込み）', async () => {
		posted = [];
		await send({ message: 'Script error.', path: '/nippou', kind: 'error' });
		await send({ message: 'Failed to fetch', path: '/nippou', kind: 'unhandledrejection' });
		await send({
			message: 'TypeError: undefined',
			stack: 'at chrome-extension://abcd/inject.js:1:1',
			path: '/nippou',
			kind: 'error'
		});

		await new Promise((r) => setTimeout(r, 500));
		expect(errors()).toHaveLength(0);
	});

	it('壊れた本文・巨大な本文でも 500 にならない', async () => {
		for (const body of ['', 'not json', '[]', '{"message":""}', '{"message":"x","kind":"nope"}']) {
			const res = await send(body);
			expect(res.status).toBe(204);
		}
		const huge = await send({ message: 'x'.repeat(200_000), path: '/', kind: 'error' });
		expect(huge.status).toBe(204);
	});

	it('Origin が無い送信は受けない（ブラウザなら必ず付く）', async () => {
		posted = [];
		const res = await fetch(`${app.origin}/api/client-error`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ message: 'Error: curl から', path: '/', kind: 'error' })
		});
		expect(res.status).toBe(204);

		await new Promise((r) => setTimeout(r, 500));
		expect(errors()).toHaveLength(0);
	});

	it('Content-Length を付けずに流し込まれても受けない', async () => {
		posted = [];
		// chunked。ヘッダーだけを見ていると全部読み込んでから弾くことになる
		const stream = new ReadableStream({
			start(controller) {
				for (let i = 0; i < 40; i++) controller.enqueue(new TextEncoder().encode('x'.repeat(1024)));
				controller.close();
			}
		});
		// 途中で読むのをやめるので、204 が返るか接続が切られるかはどちらでもよい。
		// 見たいのは「通知されない」「サーバーが死なない」の2つ。
		await fetch(`${app.origin}/api/client-error`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', origin: app.origin },
			body: stream,
			// @ts-expect-error duplex は fetch の型にまだ入っていない
			duplex: 'half'
		}).catch(() => {});

		await new Promise((r) => setTimeout(r, 500));
		expect(errors()).toHaveLength(0);

		// この後も普通に受け付ける
		const after = await send({ message: 'Error: 生きている', path: '/', kind: 'error' });
		expect(after.status).toBe(204);
		await waitForPost(1);
		expect(errors()).toHaveLength(1);
	});

	it('別サイトからの送信は受けない', async () => {
		posted = [];
		const res = await send(
			{ message: 'Error: from evil', path: '/', kind: 'error' },
			{ origin: 'https://evil.example' }
		);
		expect(res.status).toBe(204);

		await new Promise((r) => setTimeout(r, 500));
		expect(errors()).toHaveLength(0);
	});

	it('クエリに載った資格情報を通知に運ばない', async () => {
		posted = [];
		await send({
			message: 'Error: 失敗しました',
			path: '/connect?apiKey=super-secret-value',
			kind: 'error'
		});

		await waitForPost(1);
		expect(errors()).toHaveLength(1);
		expect(flat()).not.toContain('super-secret-value');
	});
});
