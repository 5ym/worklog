<script lang="ts">
	import type { PageProps } from './$types';
	import { fmtHM } from '#lib/worklog/dates.js';
	import { SOURCES, SOURCE_LABELS } from '#lib/sources.js';
	import { FREE_CONNECTION_LIMIT } from '#lib/pricing.js';
	import Start from '#lib/components/Start.svelte';
	import '@sveti/blades/content/table';
	import '@sveti/blades/content/figure';

	/** 作業の材料に付けるソース名。`billing-api` だけでは GitHub なのか読めない。 */
	const SOURCE_LABEL = Object.fromEntries(SOURCES.map((x) => [x.kind, x.label]));

	let { data }: PageProps = $props();
</script>

<svelte:head>
	<title>worklog — 先月の稼働表、今から作れます</title>
	<meta
		name="description"
		content="Slack や GitHub の活動ログから、日別の稼働開始・終了・休憩・実働を推定します。常駐エージェントのインストールは不要。先月分の稼働表を今から、無料で作れます。日ごとの行はそのまま日報の下書きになります。"
	/>
	<meta property="og:title" content="worklog — 先月の稼働表、今から作れます" />
	<meta
		property="og:description"
		content="常駐エージェント不要。API ログだけを読んで、過去の月にさかのぼって稼働表の下書きを生成します。"
	/>
	<meta property="og:type" content="website" />
</svelte:head>

<!--
	稼働表の LP。検索広告の稼働表グループと、稼働表の記事からの着地先。
	トップは日報と稼働表の入口の一覧で、探していた言葉の画面へここで分かれる。
-->
<div class="lp">
	<section class="pitch">
		<span class="eyebrow">月末の</span>
		<h1>先月の稼働表、今から作れます</h1>
		<p class="lead muted">
			{SOURCE_LABELS.join('・')} の API ログを横断して、日別の稼働開始・終了・休憩・実働を推定します。
			常駐エージェントのインストールは不要で、<strong>過去の月にも遡って生成できます</strong>。
		</p>
		{#if data.earlyAccess}
			<p class="free">
				<strong>早期利用期間中で、全機能を無料で開放しています。</strong>過去の月もすべて生成できます。
			</p>
		{:else}
			<p class="free">
				<strong>今月と先月は無料です。</strong>連携は{FREE_CONNECTION_LIMIT}つまでで、Excel / CSV / TSV
				の出力まで無料プランに含まれます。
			</p>
		{/if}
		<Start github={data.config.github} google={data.googleLoginReady} />
	</section>

	<!--
		繋ぐ前に成果物を見せる。いまの導線は「トークンを渡すまで何も見えない」形で、
		一番重い作業を価値が分かる前に要求している。
		数字は本番と同じ summarize を通しているので、実物と形が違うことはない。
	-->
	<figure class="preview panel">
		<figcaption>
			<span class="dots"><i></i><i></i><i></i></span>
			こういうものが出ます
			<span class="tag">サンプル（架空のデータ）</span>
		</figcaption>
		<div class="scroll-x">
			<table class="zebra">
				<thead>
					<tr>
						<th>日付</th>
						<th>開始</th>
						<th>終了</th>
						<th class="num">休憩</th>
						<th class="num">実働</th>
						<th>作業の材料</th>
					</tr>
				</thead>
				<tbody>
					{#each data.sample as s (s.date)}
						<tr>
							<td class="nowrap nums">{s.date}</td>
							<td class="nums">{s.start}</td>
							<td class="nums">{s.end}</td>
							<td class="num">{fmtHM(s.breakMin)}</td>
							<td class="num work">{fmtHM(s.workMin)}</td>
							<td class="notes tiny">
								<!-- キーはソースと名前の組。名前だけだと別ソースの同名が衝突する -->
								<!-- nowrap にしない。長い見出しが折り返せないとセルを突き抜ける（実物の表と同じ扱い） -->
								{#each s.notes as n (`${n.kind}\u0000${n.name}`)}
									<span class="bit">
										<!-- どのソースの記録か。billing-api だけでは GitHub なのか読めない -->
										<span class="faint">{SOURCE_LABEL[n.kind]}</span>
									<span>{n.name}</span>
										{#if n.count > 1}<span class="muted">{n.count}件</span>{/if}
									</span>
								{/each}
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	</figure>
	<p class="tiny muted prose">
		休憩は「一定時間まったく活動が無かった区間」として推定します。
		<strong>作業の材料</strong>はコミットメッセージや課題の件名・チャンネル名で、作業内容の欄を書くときの手がかりです。
		<strong>メッセージの本文は取得しません。</strong>
	</p>

	<section class="whys">
		<div>
			<h2>インストール不要</h2>
			<p class="small muted">
				PC に常駐ソフトを入れる必要がありません。客先で監視エージェントを入れられない環境でも使えます。
			</p>
		</div>
		<div>
			<h2>遡って作れる</h2>
			<p class="small muted">
				事前の準備がなくても、すでに残っている API ログから過去の月を再構成します。
			</p>
		</div>
		<div>
			<h2>テンプレート不要で提出できる</h2>
			<p class="small muted">
				整形済みの Excel でそのまま提出できます。常駐先に指定のテンプレートがあるなら、月の全日分をそろえたコピーで貼るだけです。
			</p>
		</div>
		<div>
			<h2>日報の下書きにもなる</h2>
			<p class="small muted">
				日ごとに開始・終了・実働と、その日に動いたリポジトリ・案件・チャンネルが並びます。書き忘れた日の日報も、後から埋められます。
			</p>
		</div>
	</section>
</div>

<style>
/* 実働は読みたい数字なので太く */
.work {
	font-weight: 700;
}
/* 材料の列だけは広げない。ここが伸びると時刻の列が潰れる */
.notes {
	max-width: 22rem;
}
.notes .bit {
	margin-right: 0.5rem;
	overflow-wrap: anywhere;
}
</style>
