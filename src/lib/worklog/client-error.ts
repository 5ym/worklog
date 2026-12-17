/**
 * ブラウザで起きたエラーの受け取り方。
 *
 * これまでクライアント側のエラーは**どこにも記録されていなかった**（hooks.client.ts が無かった）。
 * 連携画面で固まって帰った人がいても、それが JS の例外なのか、単に興味を失ったのかが
 * 区別できない。まずは「起きたかどうか」を Mattermost に流せる形にする。
 *
 * **$env を import しないこと。**ここを純粋に保ってユニットテストから直接呼ぶ。
 */

/** ブラウザから送られてくる中身。増やすときは受け側の検証も直すこと。 */
export interface ClientErrorReport {
	/** 例外の名前とメッセージ */
	message: string;
	/** スタック。無いこともある（cross-origin のスクリプトなど） */
	stack?: string;
	/** 起きた画面のパス。クエリは載せない（?apiKey= のような値を運ばないため） */
	path: string;
	/** どこで捕まえたか */
	kind: 'render' | 'error' | 'unhandledrejection';
	/** User-Agent。ブラウザ固有の壊れ方を切り分けるため */
	ua?: string;
}

/** 1件あたりの上限。これを超える分は切る。 */
export const MAX_MESSAGE = 300;
export const MAX_STACK = 2000;
export const MAX_PATH = 200;
export const MAX_UA = 300;

/**
 * 通知するに値しないエラーを落とす。
 *
 * ここを入れないと、最初に届くのは全部これになる。実際のバグが埋まって読まなくなる。
 *
 * - `Script error.` — 別オリジンのスクリプトの例外。ブラウザが中身を隠すので、内容がゼロ
 * - 拡張機能 — 利用者が入れた拡張が投げたもので、こちらでは直せない
 * - `ResizeObserver loop` — 仕様上ブラウザが投げるだけで、実害が無いことで知られている
 * - 読み込み中断 — 遷移や再読み込みで fetch が切れただけ
 */
const IGNORED = [
	/^Script error\.?$/i,
	/ResizeObserver loop/i,
	/^(Load failed|Failed to fetch|NetworkError|The operation was aborted|AbortError)/i,
	/Java[Ss]cript error: .*(moz|chrome)-extension/,
	/^Non-Error promise rejection captured/i
];

const EXTENSION_ORIGIN = /(chrome|moz|safari-web|ms-browser)-extension:\/\//;

/**
 * クローラ。人のブラウザではないので、そこで起きたことは利用者の体験ではない。
 *
 * 2026-09-12 に届いた `Failed to fetch dynamically imported module` は
 * AdsBot-Google-Mobile だった。チャンクは本番に存在していて（200）、
 * クローラ側の JS 実行環境が動的 import を通さなかっただけ。
 * Google の広告審査・検索のクローラは JS を「一部だけ」実行するので、この手の
 * エラーを定期的に出す。通知に混ぜると本物が埋まる。
 */
const BOT_UA =
	/AdsBot|Googlebot|Google-InspectionTool|Mediapartners-Google|bingbot|BingPreview|Applebot|DuckDuckBot|YandexBot|Baiduspider|PetalBot|Bytespider|facebookexternalhit|Twitterbot|LinkedInBot|Slackbot|Discordbot|HeadlessChrome|Lighthouse|PTST|GTmetrix|Pingdom|UptimeRobot/i;

export const isBot = (ua: string | undefined) => Boolean(ua && BOT_UA.test(ua));

export function isNoise(report: { message: string; stack?: string; ua?: string }): boolean {
	if (IGNORED.some((re) => re.test(report.message.trim()))) return true;
	// スタックの発生源が拡張機能なら、こちらのコードではない
	if (report.stack && EXTENSION_ORIGIN.test(report.stack)) return true;
	if (isBot(report.ua)) return true;
	return false;
}

/**
 * 送られてきた値を信用せずに整える。**外部からいくらでも叩ける入口**なので、
 * 型・長さ・パスの形をここで全部潰す。戻り値が null なら受け付けない。
 */
export function sanitizeReport(input: unknown): ClientErrorReport | null {
	if (typeof input !== 'object' || input === null) return null;
	const raw = input as Record<string, unknown>;

	const message = typeof raw.message === 'string' ? raw.message.trim() : '';
	if (!message) return null;

	const kind = raw.kind;
	if (kind !== 'render' && kind !== 'error' && kind !== 'unhandledrejection') return null;

	// パスは自サイトの絶対パスだけ。クエリとフラグメントは捨てる
	const rawPath = typeof raw.path === 'string' ? raw.path : '';
	const path = rawPath.startsWith('/') ? rawPath.split(/[?#]/)[0].slice(0, MAX_PATH) : '/';

	const report: ClientErrorReport = { message: message.slice(0, MAX_MESSAGE), path, kind };
	if (typeof raw.stack === 'string' && raw.stack) report.stack = raw.stack.slice(0, MAX_STACK);
	if (typeof raw.ua === 'string' && raw.ua) report.ua = raw.ua.slice(0, MAX_UA);
	return report;
}

/**
 * 通知の抑制に使う鍵。**可変値（行番号やハッシュ付きのファイル名）を混ぜない。**
 * ビルドのたびにファイル名が変わるので、スタックを鍵に入れると毎回別物として通る。
 */
export const groupKey = (r: ClientErrorReport) => `${r.kind}|${r.path}|${r.message}`;
