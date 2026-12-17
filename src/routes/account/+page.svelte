<script lang="ts">
	import type { PageProps } from './$types';
	import { PRO_PRICE_JPY_INCL_TAX } from '#lib/pricing.js';

	let { data, form }: PageProps = $props();

	const isPro = $derived(data.billing.plan === 'pro');
	/** 発行直後だけ入る平文のキー。リロードすると消える（保存していないので二度と出せない） */
	const issuedKey = $derived(form && 'apiKey' in form ? form.apiKey : null);
	const apiUrl = $derived(`${data.apiOrigin}/api/reports/YYYY-MM.csv`);
	const connectedKinds = $derived(
		Object.entries(data.connections)
			.filter(([, list]) => list.length > 0)
			.map(([k]) => k)
	);

	const statusLabel: Record<string, string> = {
		active: '有効',
		trialing: 'トライアル中',
		past_due: '支払い遅延（猶予中）',
		canceled: '解約済み',
		unpaid: '未払い',
		incomplete: '手続き未完了'
	};

	const fmtDate = (sec: number) => new Date(sec * 1000).toLocaleDateString('ja-JP');
	const fmtDateTime = (sec: number) => new Date(sec * 1000).toLocaleString('ja-JP');
</script>

<svelte:head>
	<title>アカウント — worklog</title>
</svelte:head>

<div class="stack">
	<h1>アカウント</h1>

	{#if data.upgraded}
		<div class="note ok"><span>Pro になりました。全期間の稼働表が作れます。</span></div>
	{/if}

	<section class="panel body">
		<h2>ログイン情報</h2>
		<dl>
			<dt>表示名</dt>
			<dd>{data.user?.displayName ?? '—'}</dd>
			<dt>メール</dt>
			<dd>{data.user?.email ?? '—'}</dd>
			<dt>ログイン方法</dt>
			<dd>GitHub</dd>
		</dl>
		<p class="tiny muted">
			ログイン時に要求している権限は <code>read:user</code> と <code>user:email</code> だけで、
			リポジトリの内容は読んでいません。
		</p>

		<!-- ヘッダーのメニューが使えない環境でも確実にログアウトできる経路 -->
		<form method="POST" action="/logout">
			<button type="submit" class="outline">ログアウト</button>
		</form>
	</section>

	<section class="panel body">
		<div class="cluster">
			<h2>プラン</h2>
			<span class="tag {isPro ? 'ok' : ''}">{isPro ? 'Pro' : 'Free'}</span>
		</div>

		{#if isPro}
			<dl>
				<dt>状態</dt>
				<dd>
					{data.billing.status ? (statusLabel[data.billing.status] ?? data.billing.status) : '—'}
				</dd>
				{#if data.billing.currentPeriodEnd}
					<dt>{data.billing.cancelAtPeriodEnd ? '利用終了日' : '次回請求日'}</dt>
					<dd>{fmtDate(data.billing.currentPeriodEnd)}</dd>
				{/if}
			</dl>

			{#if data.billing.cancelAtPeriodEnd}
				<div class="note info">
					<span>解約手続き済みです。上記の日付まで Pro のまま使えます。</span>
				</div>
			{/if}

			<!-- Stripe を経由せず付与された Pro（無償提供・テスト用）はポータルを開けないので出さない -->
			{#if data.billing.hasCustomer}
				<form method="POST" action="/billing/portal">
					<button type="submit" class="outline">支払い・解約の管理</button>
				</form>
				<p class="tiny muted">
					支払い方法の変更・解約・領収書の取得は Stripe の請求ポータルで行えます。
				</p>
			{:else}
				<p class="tiny muted">
					このアカウントは請求なしで Pro が有効になっています。支払い情報はありません。
				</p>
			{/if}
		{:else}
			{#if data.earlyAccess}
				<p class="small muted">
					<strong>早期利用期間中で、全機能を無料で開放しています。</strong>
					正式リリース後は、無料プランで作れるのが今月と先月のみになり、それより前は
					Pro（¥{PRO_PRICE_JPY_INCL_TAX.toLocaleString('ja-JP')}/月・税込）が必要になります。
				</p>
			{:else}
				<p class="small muted">
					無料プランで作れるのは <strong>{data.freeFloor} 以降</strong>（今月と先月）です。
					それより前の月にさかのぼるには Pro（¥{PRO_PRICE_JPY_INCL_TAX.toLocaleString('ja-JP')}/月・税込）が必要です。
				</p>
			{/if}
			<div class="cluster">
				{#if data.stripeReady}
					<form method="POST" action="/billing/checkout">
						<button type="submit">Pro にアップグレード</button>
					</form>
				{/if}
				<a href="/pricing" class="tiny">料金の詳細</a>
			</div>
			{#if data.billing.hasCustomer}
				<form method="POST" action="/billing/portal">
					<button type="submit" class="ghost mini">過去の請求を見る</button>
				</form>
			{/if}
		{/if}
	</section>

	<section class="panel body">
		<h2>連携</h2>
		{#if connectedKinds.length === 0}
			<p class="small muted">まだ何も接続されていません。</p>
		{:else}
			<div class="cluster">
				{#each connectedKinds as kind (kind)}
					<span class="tag ok">{kind}</span>
				{/each}
			</div>
		{/if}
		<div><a href="/connect" class="button outline">連携の設定</a></div>
	</section>

	<section id="api-key" class="panel body">
		<h2>API キー</h2>
		<p class="small muted">
			稼働表の CSV を、ログインせずにプログラムから取るためのキーです。cron や GitHub Actions で
			毎日の勤怠入力を自動化するときに使います。<strong>できるのは稼働表の取得だけ</strong>で、
			連携の変更やアカウントの操作はできません。
		</p>

		{#if issuedKey}
			<div class="note ok">
				<div>
					<p>
						<strong>キーを発行しました。今だけ表示します。</strong>
						この画面を離れると二度と表示できません（保存していないため）。
					</p>
					<p><code>{issuedKey}</code></p>
				</div>
			</div>
		{:else if form && 'apiKeyRevoked' in form}
			<div class="note info"><span>API キーを無効化しました。</span></div>
		{/if}

		{#if data.apiKey}
			<dl>
				<dt>キー</dt>
				<dd><code>{data.apiKey.prefix}…</code></dd>
				<dt>発行日</dt>
				<dd>{fmtDate(data.apiKey.createdAt)}</dd>
				<dt>最終利用</dt>
				<dd>{data.apiKey.lastUsedAt ? fmtDateTime(data.apiKey.lastUsedAt) : 'まだ使われていません'}</dd>
			</dl>
			<div class="cluster">
				<form method="POST" action="?/apiKeyCreate">
					<button type="submit" class="outline">再発行する</button>
				</form>
				<form method="POST" action="?/apiKeyRevoke">
					<button type="submit" class="ghost mini">無効化する</button>
				</form>
			</div>
			<p class="tiny muted">
				再発行すると古いキーはその場で使えなくなります。漏れた疑いがあるときは再発行してください。
			</p>
		{:else}
			<form method="POST" action="?/apiKeyCreate">
				<button type="submit">発行する</button>
			</form>
		{/if}

		<p class="small"><strong>使い方</strong></p>
		<pre><code>curl -H "Authorization: Bearer &lt;キー&gt;" {apiUrl}</code></pre>
		<p class="tiny muted">
			画面の「CSV をダウンロード」と同じものが返ります。保存した推定の既定値が使われ、
			<code>?break=45&amp;tz=Asia/Tokyo</code> のように画面と同じクエリで上書きできます。
			プランの範囲（無料は今月と先月）も画面と同じです。
		</p>
	</section>

	<!-- 取り消せない操作。枠を赤くして、他の節と見分けが付くようにする -->
	<section class="panel body danger-zone">
		<h2>アカウントの削除</h2>
		<p class="small muted">
			アカウントと、保存しているすべてのトークン・API キー・接続情報を削除します。<strong
				>取り消せません。</strong
			>
		</p>
		<p class="tiny muted">
			Slack 側でアプリごと無効化したい場合は、削除後に Slack の設定から作成したアプリも削除してください。
			{#if isPro}
				Pro を利用中の場合は、先に請求ポータルで解約してください（削除しても課金は自動では止まりません）。
			{/if}
		</p>

		{#if data.confirmError}
			<div class="note err">
				<span>
					確認の入力が一致しませんでした。「{data.user?.email ?? 'delete'}」を正確に入力してください。
				</span>
			</div>
		{/if}

		<form method="POST" action="/account/delete" class="stack tight">
			<label class="field">
				<span class="lab">確認のため「{data.user?.email ?? 'delete'}」と入力してください</span>
				<input type="text" name="confirm" required autocomplete="off" />
			</label>
			<div>
				<button type="submit" class="solid-danger">アカウントを削除する</button>
			</div>
		</form>
	</section>
</div>

<style>
dl {
	display: grid;
	grid-template-columns: auto 1fr;
	gap: 0.2rem 1rem;
	font-size: 0.9rem;
}
dt {
	color: var(--wl-muted);
}
dd {
	margin: 0;
	overflow-wrap: anywhere;
}
.danger-zone {
	border-color: color-mix(in srgb, var(--wl-err) 45%, transparent);
}
.danger-zone h2 {
	color: var(--wl-err);
}
.danger-zone input {
	max-width: 22rem;
}
</style>
