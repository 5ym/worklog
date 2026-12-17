<script lang="ts">
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<svelte:head>
	<title>ログイン — worklog</title>
</svelte:head>

<div class="box">
	<div>
		<h1>ログイン</h1>
		<p class="small muted">アカウントは自動で作られます。登録の手続きはありません。</p>
	</div>

	<div class="panel body">
		<!--
			Google を上に置く。稼働表が要るのは常駐・業務委託の人全般で、
			エンジニアだけではない。資料を書く仕事の人は GitHub を持っていないか、
			持っていても「ログインに使うもの」と認識していない。
		-->
		{#if data.googleLoginReady}
			<!-- /auth/* はページの無い +server.ts。reload を付けないとルーターが 404 の handleError を呼んでから遷移する（src/lib/server-route-links.test.ts） -->
			<a href="/auth/google" data-sveltekit-reload class="button">Google でログイン</a>
		{/if}
		<a href="/auth/github" data-sveltekit-reload class="button outline">GitHub でログイン</a>

		<p class="tiny muted">
			どちらで入っても同じアカウントになります（同じメールアドレスの場合）。
		</p>
	</div>

	<p class="tiny muted">
		取得するのは<strong>名前・メールアドレス・アイコン</strong>だけです。GitHub のリポジトリや
		Google ドライブの中身は、ログインでは読みません。
	</p>

	<p class="tiny muted">
		続行すると<a href="/terms">利用規約</a>と<a href="/privacy">プライバシーポリシー</a>に同意したものとみなします。
	</p>
</div>

<style>
.box {
	display: flex;
	width: 100%;
	max-width: 26rem;
	flex-direction: column;
	gap: 1.25rem;
	margin-inline: auto;
}
/* ログインの選択肢は縦に積む。並べると押し間違える */
.box .button {
	width: 100%;
}
</style>
