/** API ごとのエラー。message はそのまま画面に出す前提で日本語にしておく。 */
export class SourceError extends Error {
	constructor(
		public readonly source: string,
		message: string
	) {
		super(message);
		this.name = 'SourceError';
	}
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** レート制限のヘッダから待機秒数を決める。Retry-After 優先、無ければ reset までの差分。 */
function waitSecondsFrom(res: Response, fallback: number): number {
	const retryAfter = res.headers.get('retry-after');
	if (retryAfter) return Math.max(1, Number(retryAfter) || fallback);

	const reset = Number(res.headers.get('x-ratelimit-reset') ?? '0');
	if (reset) return Math.max(1, reset - Math.ceil(Date.now() / 1000));

	return fallback;
}

/** レート制限とみなす条件。ヘッダの流儀がサービスごとに違うので呼び出し側が決める。 */
export const rateLimited = {
	/** 429 のみ (Slack / OpenProject) */
	status429: (res: Response) => res.status === 429,
	/** 429 か、残枠 0 の 403 (GitHub / Backlog) */
	statusOrRemaining: (res: Response) =>
		res.status === 429 ||
		(res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0')
};

export interface RetryOptions {
	source: string;
	/** 既定は 5 回 */
	attempts?: number;
	/** ヘッダから待機秒数が取れなかった場合の秒数 */
	fallbackWaitSec?: number;
	isRateLimited?: (res: Response) => boolean;
}

/** 接続そのものに失敗する回数。レート制限とは別に数える。 */
const NETWORK_ATTEMPTS = 3;

/**
 * レート制限と**一時的な接続失敗**を待って再試行する fetch。
 * 各取得ソースで同じループを書いていたので共通化した。
 * レスポンスの解釈（成否の判定やエラー文言）は呼び出し側に残す — サービスごとに違うため。
 *
 * 接続失敗を再試行するのは、実際に「Unable to connect」で**その月の1ソースが丸ごと0件**に
 * なったため。あとから同じ URL を叩くと普通に応答した（名前解決か経路の一時的な失敗）。
 * 月1回の集計で、瞬間的な失敗がそのまま稼働の欠落になるのは割に合わない。
 */
export async function fetchWithRetry(
	url: string,
	init: RequestInit,
	opts: RetryOptions
): Promise<Response> {
	const {
		source,
		attempts = 5,
		fallbackWaitSec = 30,
		isRateLimited = rateLimited.status429
	} = opts;

	let networkFailures = 0;

	for (let i = 0; i < attempts; i++) {
		let res: Response;
		try {
			res = await fetch(url, init);
		} catch (e) {
			// 接続できない・切れた。数回だけ間を置いて試し直す
			if (++networkFailures >= NETWORK_ATTEMPTS) throw e;
			await sleep(networkFailures * 500);
			i--; // レート制限の試行回数は消費しない
			continue;
		}
		if (!isRateLimited(res)) return res;
		await sleep((waitSecondsFrom(res, fallbackWaitSec) + 1) * 1000);
	}

	throw new SourceError(source, `${source} のレート制限が続いたため中断しました。`);
}

/** 認証エラー・その他のエラーを SourceError に変換する共通処理。 */
export async function ensureOk(
	res: Response,
	source: string,
	label: string,
	unauthorizedMessage: string,
	unauthorizedStatuses: number[] = [401]
): Promise<void> {
	if (res.ok) return;
	if (unauthorizedStatuses.includes(res.status)) throw new SourceError(source, unauthorizedMessage);

	const text = await res.text();
	throw new SourceError(
		source,
		`${label} がエラーを返しました (HTTP ${res.status}): ${text.slice(0, 160)}`
	);
}
