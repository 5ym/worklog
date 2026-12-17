<script lang="ts">
	import type { PageProps } from './$types';
	import { FREE_CONNECTION_LIMIT, PLAN_FEATURES, PRO_PRICE_JPY_INCL_TAX } from '#lib/pricing.js';
	import '@sveti/blades/content/table';

	let { data }: PageProps = $props();

	const isPro = $derived(data.billing?.plan === 'pro');
</script>

<svelte:head>
	<title>料金 — worklog</title>
	<meta name="description" content="worklog の料金。先月分の稼働表は無料で作れます。" />
</svelte:head>

<div class="stack">
	<div>
		<h1>料金</h1>
		{#if data.earlyAccess}
			<p class="small muted">下記が正式リリース後の料金です。</p>
		{:else}
			<p class="small muted">
				今月と先月の稼働表は<strong>無料で、出力まで</strong>作れます。
				それより前の月にさかのぼる場合と、連携を{FREE_CONNECTION_LIMIT}つより多く繋ぐ場合に Pro が必要です。
			</p>
		{/if}
	</div>

	{#if data.earlyAccess}
		<div class="note info">
			<div>
				<strong>早期利用期間中：全機能を無料で開放しています</strong>
				<p class="tiny">
					いまは Pro の機能（全期間の遡及・連携の追加）も無料で使えます。正式リリースの前に告知します。
				</p>
			</div>
		</div>
	{/if}

	{#if data.canceled}
		<div class="note info"><span>決済を中断しました。無料プランはそのまま使えます。</span></div>
	{/if}

	<div class="plans">
		<!-- Free -->
		<section class="panel body">
			<h2>Free</h2>
			<p class="price">¥0</p>
			<p class="tiny muted">カード登録不要</p>
			<ul class="small">
				<li>稼働表を生成（サービスは自由に選べます）</li>
				<li><strong>連携は{FREE_CONNECTION_LIMIT}つまで</strong></li>
				<li><strong>今月＋先月</strong>（{data.freeFloor} 以降）</li>
				<li>Excel / CSV / TSV の出力</li>
				<li>生成・再計算は無制限</li>
			</ul>
			{#if !data.billing}
				<div><a href="/login" class="button outline">無料で始める</a></div>
			{/if}
		</section>

		<!-- Pro。選んでほしいほうなので枠を主色にする -->
		<section class="panel body pro">
			<div class="cluster">
				<h2>Pro</h2>
				{#if isPro}<span class="tag ok">利用中</span>{/if}
			</div>
			<p class="price">
				¥{PRO_PRICE_JPY_INCL_TAX.toLocaleString('ja-JP')}<span class="per">/月</span>
			</p>
			<p class="tiny muted">税込・いつでも解約できます</p>
			{#if data.earlyAccess}
				<p class="tiny muted">早期利用期間中は契約しなくても全機能が使えます。</p>
			{/if}
			<ul class="small">
				<li><strong>全期間の遡及</strong> — 何ヶ月前でも生成できます</li>
				<li>
					<strong>連携を無制限に追加</strong> —
					ソースを足すほど活動の空白が埋まり、休憩の誤判定が減ります。掛け持ちで常駐先ごとにワークスペースが分かれていても1枚にまとめられます
				</li>
			</ul>

			<div>
				{#if isPro}
					<form method="POST" action="/billing/portal">
						<button type="submit" class="outline">支払い・解約の管理</button>
					</form>
				{:else if !data.billing}
					<a href="/login" class="button">ログインして始める</a>
				{:else if !data.stripeReady}
					<div class="note warn">
						<span>決済の設定が未完了です（<code>STRIPE_*</code> の環境変数）。</span>
					</div>
				{:else}
					<form method="POST" action="/billing/checkout">
						{#if data.next}<input type="hidden" name="next" value={data.next} />{/if}
						<button type="submit">
							{data.earlyAccess ? '先に契約する' : 'Pro にアップグレード'}
						</button>
					</form>
				{/if}
			</div>
		</section>
	</div>

	<div class="panel scroll-x">
		<table>
			<thead>
				<tr>
					<th>機能</th>
					<th class="mid">Free</th>
					<th class="mid">Pro</th>
				</tr>
			</thead>
			<tbody>
				{#each PLAN_FEATURES as f (f.label)}
					<tr>
						<td>{f.label}</td>
						<td class="mid">
							{#if f.free === true}<span class="yes">✓</span>
							{:else if f.free === false}<span class="faint">—</span>
							{:else}{f.free}{/if}
						</td>
						<td class="mid">
							{#if f.pro === true}<span class="yes">✓</span>
							{:else if f.pro === false}<span class="faint">—</span>
							{:else}{f.pro}{/if}
						</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>

	<section class="faq prose">
		<h2>よくある質問</h2>
		<p>
			<strong>無料のままでも稼働表は出力できますか。</strong>
			できます。Excel / CSV / TSV のダウンロードとスプレッドシート用のコピーは無料プランに含まれます。請求のための提出作業を止めないためです。
		</p>
		<p>
			<strong>生成回数の制限はありますか。</strong>
			ありません。休憩の閾値などを変えて何度でも再計算できます。既定値が妥当かは本人しか判断できないためです。
		</p>
		<p>
			<strong>解約はどうしますか。</strong>
			アカウント画面から Stripe の請求ポータルを開いて、いつでも解約できます。解約後も当月末までは Pro のままです。
		</p>
	</section>
</div>

<style>
.plans {
	display: grid;
	gap: 1rem;
	align-items: start;
}
@media (width >= 44rem) {
	.plans {
		grid-template-columns: 1fr 1fr;
	}
}
/* 選んでほしいほう。枠と上の帯で分かるようにする */
.pro {
	border-color: var(--pico-primary);
	box-shadow: 0 0 0 1px var(--pico-primary) inset;
}
.price {
	font-size: 2rem;
	font-weight: 700;
	line-height: 1.1;
}
.price .per {
	font-size: 1rem;
	font-weight: 400;
}
.plans ul {
	margin: 0.2rem 0 0;
	padding-left: 1.2rem;
}
.plans li + li {
	margin-top: 0.3rem;
}
.mid {
	text-align: center;
}
.yes {
	color: var(--wl-ok);
	font-weight: 700;
}
.faq h2 {
	margin-bottom: 0.5rem;
}
.faq p + p {
	margin-top: 0.75rem;
}
</style>
