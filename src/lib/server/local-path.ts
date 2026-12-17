const BASE = 'http://local.invalid';

/**
 * 画面から受け取った戻り先 (`next`) を、このサイトの中の道に限って返す。外を指すなら undefined。
 *
 * `startsWith('/')` だけだと `//evil.example` や `/\evil.example` が通る。ブラウザはこれを
 * 別のホストとして読むので、ログイン後や決済の戻りで外のサイトへ飛ばせてしまう (開いたリダイレクト)。
 * SvelteKit 3 では外向きの `redirect()` が例外になるので、今は 500 で落ちる。
 * URL として解いて、元と同じオリジンのままのものだけ通す。
 */
export function localPath(next: string | null | undefined): string | undefined {
	if (!next || !next.startsWith('/') || next.startsWith('//') || next.includes('\\')) return undefined;
	let url: URL;
	try {
		url = new URL(next, BASE);
	} catch {
		return undefined;
	}
	if (url.origin !== BASE) return undefined;
	return url.pathname + url.search + url.hash;
}
