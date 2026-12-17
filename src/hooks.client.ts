import type { HandleClientError } from '@sveltejs/kit/hooks';
import type { ClientErrorReport } from '#lib/worklog/client-error.js';

/**
 * ブラウザで起きたエラーをサーバーへ送る。
 *
 * これまでクライアント側は完全に無音だった。サーバーのエラーは Mattermost に出るのに、
 * 画面が壊れて操作できなくなった人のことは誰も知りようがなかった。
 *
 * SvelteKit の handleError は**描画・遷移の途中で投げられたもの**しか拾わない。
 * イベントハンドラの中で投げた例外や、握られなかった Promise は素通りするので、
 * window のイベントも合わせて拾う。
 *
 * ここで例外を出すと自分を呼び戻して止まらなくなる。全部握りつぶす。
 */

/** 1回のページ読み込みで送る上限。壊れた再描画のループで撃ち続けないため。 */
const MAX_PER_PAGE = 5;
let sent = 0;

/** 同じものを何度も送らない。鍵は文言とパスだけ（行番号はビルドで変わる）。 */
const seen = new Set<string>();

function report(input: Omit<ClientErrorReport, 'path' | 'ua'>): void {
	try {
		if (sent >= MAX_PER_PAGE) return;
		const path = location.pathname;
		const key = `${input.kind}|${path}|${input.message}`;
		if (seen.has(key)) return;
		seen.add(key);
		sent++;

		const body: ClientErrorReport = { ...input, path, ua: navigator.userAgent };
		// keepalive: 遷移や離脱の途中で捨てられないように
		void fetch('/api/client-error', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(body),
			keepalive: true
		}).catch(() => {});
	} catch {
		// 記録の失敗で画面を巻き込まない
	}
}

/** Error 以外（文字列や DOM の Event）も投げられるので、何が来ても文字にする。 */
function describe(value: unknown): { message: string; stack?: string } {
	if (value instanceof Error) {
		return { message: `${value.name}: ${value.message}`, stack: value.stack };
	}
	if (typeof value === 'string') return { message: value };
	try {
		return { message: JSON.stringify(value) ?? String(value) };
	} catch {
		return { message: String(value) };
	}
}

export const handleError: HandleClientError = ({ kind, error }) => {
	// `error(...)` で投げたもの (kind: 'app') は SvelteKit 3 からここを通る。2 までと同じく送らない
	if (kind === 'app') return;
	report({ ...describe(error), kind: 'render' });
	// 画面に出す文言は変えない（既存の +error.svelte がそのまま使う）
	return { message: '処理中にエラーが発生しました。' };
};

if (typeof window !== 'undefined') {
	window.addEventListener('error', (e) => {
		// リソースの読み込み失敗（img/script）は error が発火するが例外ではない
		if (!(e instanceof ErrorEvent)) return;
		report({ ...describe(e.error ?? e.message), kind: 'error' });
	});

	window.addEventListener('unhandledrejection', (e) => {
		report({ ...describe(e.reason), kind: 'unhandledrejection' });
	});
}
