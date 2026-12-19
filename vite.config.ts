import adapter from '@sveltejs/adapter-bun';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';

export default defineConfig(({ command }) => ({
	plugins: [
		sveltekit({
			// Svelte 6 で既定になるまで、自前のコンポーネントは runes で
			compilerOptions: {
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},
			// コンパイラの警告 (a11y など) でビルドを落とす。dev では出すだけ
			onwarn(warning, handler) {
				handler(warning);
				if (command === 'build') process.exitCode = 1;
			},
			// CSV の API は集計を待ってからヘッダーを返すので、Bun の既定 (10 秒) では応答の前に切られる
			// (2026-11-21)。経路の時間切れ (110 秒) より長くする。上限は 255。
			// 画面のファイルも埋め込んだ 1 つの実行ファイル (build/server) にし、使わない API を外す (trim)。
			// BUN_TARGET (Dockerfile) があれば別の CPU 向けに作る
			adapter: adapter({
				serverOptions: { idleTimeout: 120 },
				buildOptions: {
					compile: {
						trim: true,
						...(process.env.BUN_TARGET && { target: process.env.BUN_TARGET as Bun.Build.CompileTarget })
					}
				}
			}),
			// E2E は vite dev を何本も立てるので、生成物 (dev の環境変数を含む) の置き場をアプリごとに分ける
			outDir: process.env.SVELTEKIT_OUT_DIR || '.svelte-kit',
			// デプロイで消えたチャンクを開きっぱなしのタブが取りに行かないよう、版を見て次の遷移をフルリロードに
			version: { pollInterval: 60_000 }
		})
	],
	// コンテナの中で、本番 (adapter-bun) と同じ 3000 で待ち受ける
	server: { host: true, port: 3000 },
	// bun:sqlite は Bun が持つので束ねない
	ssr: { external: ['bun:sqlite'] }
}));
