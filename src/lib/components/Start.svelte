<script lang="ts">
	/**
	 * 「無料で始める」の並び。トップ・日報・稼働表の3つの LP で同じものを出す。
	 * 3か所に書き写していたら、Google ログインを足したときに1か所だけ古いままになった。
	 */
	let { github, google }: { github: boolean; google: boolean } = $props();
</script>

{#if !github}
	<!-- ローカル開発でしか出ない。設定が無いまま「始める」を押させないための表示 -->
	<div class="note warn">
		<div>
			<strong>GitHub OAuth が未設定です</strong>
			<p class="tiny">
				<code>compose.override.yml.example</code> を参考に <code>compose.override.yml</code> を作り、
				<code>GITHUB_CLIENT_ID</code> と <code>GITHUB_CLIENT_SECRET</code> を設定してください。
			</p>
		</div>
	</div>
{:else}
	<!-- /auth/* はページの無い +server.ts。reload を付けないとルーターが 404 の handleError を呼んでから遷移する（src/lib/server-route-links.test.ts） -->
	<div class="cta">
		{#if google}
			<a href="/auth/google" data-sveltekit-reload class="button">Google で無料で始める</a>
			<a href="/auth/github" data-sveltekit-reload class="button outline">GitHub で始める</a>
		{:else}
			<a href="/auth/github" data-sveltekit-reload class="button">GitHub で無料で始める</a>
		{/if}
		<a href="/pricing" class="tiny">料金を見る</a>
	</div>
	<p class="tiny muted">
		取得するのは名前・メールアドレス・アイコンだけです。<strong
			>リポジトリやドライブの中身は、ログインでは読みません。</strong
		>
	</p>
{/if}

<style>
.cta {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: 0.75rem;
}
</style>
