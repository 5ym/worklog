import { describe, expect, it } from 'bun:test';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * `+server.ts` だけのルート（ページが無い）へ `<a>` で飛ぶときは `data-sveltekit-reload` を付ける。
 *
 * 付けないと、クライアントのルーターがクリックを横取りしてページを探し、見つからずに
 * **404 の handleError を呼んでから**ページごと遷移する（SvelteKit の client.js、
 * `navigate` → `handle_error(SvelteKitError(404))` → `server_fallback` → `native_navigation`）。
 * 遷移自体は成功するので画面は壊れないが、hooks.client.ts が 404 をエラーとして通知し、
 * 実際に「Google で始める」を押した人の分が 🚨 として届いた（2026-09-11、3件、全部これ）。
 *
 * 本物のエラーが偽陽性に埋まるので、リンク側で止める。ここは全ルートを機械的に見る。
 */

const ROUTES = join(import.meta.dir, '..', 'routes');

/** ページを持たない `+server.ts` のルートを列挙する。 */
function serverOnlyRoutes(dir = ROUTES, acc: string[] = []): string[] {
	for (const name of readdirSync(dir)) {
		const p = join(dir, name);
		if (statSync(p).isDirectory()) serverOnlyRoutes(p, acc);
		else if (name === '+server.ts' && !existsSync(join(dir, '+page.svelte')))
			acc.push('/' + relative(ROUTES, dir).replaceAll('\\', '/'));
	}
	return acc;
}

function svelteFiles(dir = ROUTES, acc: string[] = []): string[] {
	for (const name of readdirSync(dir)) {
		const p = join(dir, name);
		if (statSync(p).isDirectory()) svelteFiles(p, acc);
		else if (name.endsWith('.svelte')) acc.push(p);
	}
	return acc;
}

describe('サーバーだけのルートへのリンク', () => {
	const routes = serverOnlyRoutes();

	it('列挙できている（ログインの入口が含まれる）', () => {
		expect(routes).toContain('/auth/google');
		expect(routes).toContain('/auth/github');
	});

	it('<a href> で飛ぶものは全部 data-sveltekit-reload を持つ', () => {
		const offenders: string[] = [];
		for (const file of svelteFiles()) {
			const src = readFileSync(file, 'utf-8');
			// href の値が対象ルートそのもの（クエリ付きは含めない：そういう用途は今のところ無い）
			for (const m of src.matchAll(/<a\b([^>]*?)href="([^"?#]+)"([^>]*)>/g)) {
				const [, before, href, after] = m;
				if (!routes.includes(href)) continue;
				if (/data-sveltekit-reload/.test(before + after)) continue;
				offenders.push(`${relative(process.cwd(), file)} → ${href}`);
			}
		}
		expect(offenders).toEqual([]);
	});
});
