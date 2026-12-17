<script lang="ts">
	import { OPERATOR, field, missingOperatorFields } from '#lib/legal.js';
	import { PRO_PRICE_JPY_INCL_TAX } from '#lib/pricing.js';

	const missing = missingOperatorFields();
</script>

<svelte:head>
	<title>特定商取引法に基づく表記 — worklog</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<article class="doc prose">
	<h1>特定商取引法に基づく表記</h1>

	{#if missing.length}
		<div class="note warn">
			<span>
				未記入の項目があります（{missing.join('・')}）。<code>src/lib/legal.ts</code> を編集してください。
			</span>
		</div>
	{/if}

	<dl class="kv">
		<dt>事業者名</dt>
		<dd>{field(OPERATOR.name)}</dd>

		<dt>運営責任者</dt>
		<dd>{field(OPERATOR.representative)}</dd>

		<dt>所在地</dt>
		<dd>{field(OPERATOR.address)}</dd>

		<dt>電話番号</dt>
		<dd>{field(OPERATOR.phone)}</dd>

		<dt>メールアドレス</dt>
		<dd>{field(OPERATOR.email)}</dd>

		<dt>販売価格</dt>
		<dd>
			Pro プラン 月額 {PRO_PRICE_JPY_INCL_TAX.toLocaleString('ja-JP')}円（税込）。
			消費税の内訳は決済画面に表示されます。無料プランの利用に料金は発生しません。
		</dd>

		<dt>商品代金以外の必要料金</dt>
		<dd>インターネット接続に必要な通信料はお客様の負担となります。</dd>

		<dt>お支払い方法</dt>
		<dd>クレジットカード（Stripe による決済）</dd>

		<dt>お支払い時期</dt>
		<dd>
			初回はお申し込み時に決済されます。以降は毎月、同じ日に自動で更新・決済されます。
		</dd>

		<dt>サービスの提供時期</dt>
		<dd>決済完了後、ただちにご利用いただけます。</dd>

		<dt>解約について</dt>
		<dd>
			アカウント画面の請求ポータルからいつでも解約できます。解約後も、支払い済みの期間の末日まではご利用いただけます。
		</dd>

		<dt>返品・キャンセルについて</dt>
		<dd>
			サービスの性質上、提供開始後の返金には応じられません。ただし当方の責による障害でサービスが利用できなかった場合は、
			個別にご相談ください。
		</dd>

		<dt>動作環境</dt>
		<dd>
			最新版の Google Chrome / Safari / Firefox / Microsoft Edge。 稼働表の生成には Slack
			のユーザートークンの登録が必要です。
		</dd>
	</dl>
</article>
