import adapter from '@sveltejs/adapter-bun';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';

export default defineConfig(({ command }) => ({
	plugins: [
		sveltekit({
			compilerOptions: {
				// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},

			// コンパイラの警告 (a11y など) でビルドを落とす。dev では出すだけ
			onwarn(warning, handler) {
				handler(warning);
				if (command === 'build') process.exitCode = 1;
			},

			// Bun.serve は既定で、10秒（時計の刻みが粗いので実際は12秒前後）何も送らない接続を切る。
			// CSV の API は集計を待ってからヘッダーを返すので、集計が12秒を超えると応答の前に切られ、
			// 前段の Envoy は「reset before headers」の 503 を返す（2026-11-21、kot-autofill が落ちた）。
			// 運営時の経路の時間切れ（HTTPRoute の 110 秒）より長くし、時間切れは経路に任せる。
			// 上限は 255。環境変数 CONNECTION_IDLE_TIMEOUT が付いていればそちらが勝つ
			adapter: adapter({ serverOptions: { idleTimeout: 120 } }),

			// E2E は同じ場所で vite dev を何本も立てるので、生成物の置き場をアプリごとに分ける。
			// kit 3.1 から dev の環境変数が生成物 (generated/dev/env/config.js) に書き込まれ、
			// 置き場が同じだと、後から立てたアプリの値 (DATABASE_PATH など) に先のアプリが差し替わる。
			outDir: process.env.SVELTEKIT_OUT_DIR || '.svelte-kit',

			// デプロイでハッシュ付きチャンクが差し替わると、開きっぱなしのタブは
			// 消えたファイルを取りに行って遷移に失敗する（クリックしても何も起きなくなる）。
			// 定期的にバージョンを見に行き、変わっていたら次の遷移をフルリロードにする。
			// 60秒に1度、数十バイトの JSON を取るだけなので負荷は無視できる。
			version: { pollInterval: 60_000 }
		})
	],

	server: {
		// コンテナ内で動かすので 0.0.0.0 で待ち受ける
		host: true,
		// Dockerfile の EXPOSE と本番(adapter-bun)に合わせる。
		// ここを 5173 のままにすると、前段のリバースプロキシが公開ポート 3000 へ繋いで Bad Gateway になる。
		port: 3000
	},

	// bun:sqlite は bun ランタイムが提供するので、バンドルせず実行時 import に残す
	ssr: {
		external: ['bun:sqlite']
	},
	optimizeDeps: {
		exclude: ['bun:sqlite']
	},
	build: {
		rollupOptions: {
			external: ['bun:sqlite']
		}
	}
}));
