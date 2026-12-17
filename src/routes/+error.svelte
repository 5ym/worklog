<script lang="ts">
	import { page } from '$app/state';

	const title = $derived(page.status === 404 ? 'ページが見つかりません' : 'エラーが発生しました');
</script>

<svelte:head>
	<title>{title} — worklog</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<div class="box">
	<p class="code mono faint">{page.status}</p>
	<h1>{title}</h1>

	{#if page.error?.message}
		<div class="note err"><span>{page.error.message}</span></div>
	{/if}

	{#if page.status === 404}
		<p class="small muted">URL が変わったか、削除された可能性があります。</p>
	{:else}
		<p class="small muted">
			時間をおいて試しても直らない場合は、連携の設定を確認してください。トークンが失効していることがあります。
		</p>
	{/if}

	<div class="cluster">
		<a href="/" class="button">トップへ</a>
		{#if page.status !== 404}
			<a href="/connect" class="button outline">連携の設定</a>
		{/if}
	</div>
</div>

<style>
.box {
	display: flex;
	width: 100%;
	max-width: 32rem;
	flex-direction: column;
	gap: 1rem;
	margin-inline: auto;
	padding-block: 2rem;
}
.code {
	font-size: 2.5rem;
	font-weight: 700;
	line-height: 1;
}
</style>
