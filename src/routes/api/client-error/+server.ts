import type { RequestHandler } from './$types';
import { notifyError } from '#lib/server/notify.js';
import { groupKey, isNoise, sanitizeReport } from '#lib/worklog/client-error.js';

/**
 * ブラウザで起きたエラーの受け口。
 *
 * **ログイン前でも受ける。** 広告から来た人が LP で落ちているかどうかが一番知りたく、
 * その人はまだログインしていない。だから認証で守れない。代わりに次で守る。
 *
 * 1. 本文の大きさを**読みながら**切る。Content-Length は付いてこないことがある（chunked）ので、
 *    ヘッダーだけを見ていると全部読み込んでから弾くことになる
 * 2. 自サイトからの送信だけ受ける。**Origin が無いものも受けない。**
 *    同一オリジンの POST には主要なブラウザが必ず Origin を付けるので、
 *    無いものはブラウザ以外だと見なしてよい
 * 3. 内容に関係なく件数で止める。notifyError の抑制は**内容が同じとき**しか効かないので、
 *    毎回違う文字列を投げられると素通りしてしまう
 *
 * 返すのは常に 204。何が弾かれたかを外から観測させない。
 */

/** 本文の上限。これを超えたら読まずに捨てる。 */
const MAX_BODY_BYTES = 8 * 1024;

/** 件数での制限。窓の中で通す最大数。 */
const WINDOW_SEC = 10 * 60;
const MAX_PER_WINDOW = 20;

let windowStart = 0;
let countInWindow = 0;

function withinRateLimit(nowSec: number): boolean {
	if (nowSec - windowStart >= WINDOW_SEC) {
		windowStart = nowSec;
		countInWindow = 0;
	}
	if (countInWindow >= MAX_PER_WINDOW) return false;
	countInWindow++;
	return true;
}

const noContent = () => new Response(null, { status: 204 });

/**
 * 上限まで読んで、超えたらそこで読むのをやめる。
 *
 * `request.text()` だと Content-Length の有無に関わらず全部読み込んでから返るので、
 * ヘッダーを付けずにいくらでも流し込める。読みながら止める。
 */
async function readCapped(request: Request, maxBytes: number): Promise<string | null> {
	if (!request.body) return null;
	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			total += value.byteLength;
			if (total > maxBytes) {
				void reader.cancel();
				return null;
			}
			chunks.push(value);
		}
	} catch {
		return null;
	}
	const buf = new Uint8Array(total);
	let at = 0;
	for (const c of chunks) {
		buf.set(c, at);
		at += c.byteLength;
	}
	return new TextDecoder().decode(buf);
}

export const POST: RequestHandler = async ({ request, url, locals }) => {
	// Origin が無いものも弾く（ブラウザなら必ず付く）
	if (request.headers.get('origin') !== url.origin) return noContent();

	const declared = Number(request.headers.get('content-length') ?? 0);
	if (declared > MAX_BODY_BYTES) return noContent();

	const text = await readCapped(request, MAX_BODY_BYTES);
	if (text === null) return noContent();

	let body: unknown;
	try {
		body = JSON.parse(text);
	} catch {
		return noContent();
	}

	const report = sanitizeReport(body);
	if (!report || isNoise(report)) return noContent();
	if (!withinRateLimit(Math.floor(Date.now() / 1000))) return noContent();

	// 誰のブラウザかは「ログイン済みか」までにする。個人の識別子は通知に載せない
	const who = locals.user ? 'ログイン済み' : '未ログイン';
	// **Error に包まない。** notifyError は Error なら name/message に stack を足すが、
	// stack には message が既に入るので文言が二重になり、しかも積まれるのは
	// ブラウザではなく**このサーバーの**スタックになる。文字列で渡せばそのまま出る。
	notifyError(
		'ブラウザのエラー',
		`${report.message}\n${report.stack ?? '(スタックなし)'}`,
		`${report.path} / ${report.kind} / ${who}${report.ua ? ` / ${report.ua}` : ''}`
	);
	// notifyError の抑制は本文で効くが、スタックが揺れると別物になる。
	// 実際のまとまりは groupKey なので、ログにはそちらを出しておく
	console.error(`[client error] ${groupKey(report)}`);

	return noContent();
};
