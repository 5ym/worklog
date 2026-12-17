<script lang="ts">
	import type { PageProps } from './$types';
	import { FREE_CONNECTION_LIMIT } from '#lib/pricing.js';
	import { SOURCE_LABELS } from '#lib/sources.js';
	import Start from '#lib/components/Start.svelte';
	import '@sveti/blades/content/figure';

	let { data }: PageProps = $props();

	let copied = $state(false);
	async function copy(text: string) {
		await navigator.clipboard.writeText(text);
		copied = true;
		setTimeout(() => (copied = false), 2000);
	}

	/** 日付だけ変えて、粒度の指定は引き継ぐ */
	function dayHref(date: string, notes?: string) {
		const q = new URLSearchParams();
		q.set('date', date);
		if (notes) q.set('notes', notes);
		return `/nippou?${q}`;
	}
</script>

<svelte:head>
	<title>{data.mode === 'day' ? `${data.date} の日報 — worklog` : 'worklog — 日報、書かずに作れます'}</title>
	{#if data.mode === 'landing'}
		<meta
			name="description"
			content="Slack や GitHub の活動ログから、その日の開始・終了・実働と、やったことの箇条書きを日報の下書きにします。インストール不要。書き忘れた日の日報も後から作れます。"
		/>
		<meta property="og:title" content="worklog — 日報、書かずに作れます" />
		<meta
			property="og:description"
			content="Slack や GitHub の活動ログから日報の下書きを作ります。書き忘れた日も後から作れます。"
		/>
	{/if}
</svelte:head>

{#if data.mode === 'landing'}
	<!--
		検索広告の「日報」グループの着地先。トップと同じ製品を、日報を探して来た人の言葉で見せる。
		見出し・見本・ボタンの順は広告の見出しと揃えてある（広告で言ったことが最初に目に入るように）。
	-->
	<div class="lp">
		<section class="hero">
			<div class="pitch">
				<span class="eyebrow">毎日の</span>
				<h1>日報、書かずに作れます</h1>
				<p class="lead muted">
					{SOURCE_LABELS.join('・')} の活動ログから、その日の開始・終了・実働と、やったことの箇条書きを日報の下書きにします。
					常駐エージェントのインストールは不要で、<strong>書き忘れた日の日報も後から作れます</strong>。
				</p>
				{#if data.earlyAccess}
					<p class="free">
						<strong>早期利用期間中で、全機能を無料で開放しています。</strong>過去の月もすべて作れます。
					</p>
				{:else}
					<p class="free">
						<strong>今月と先月は無料です。</strong>連携は{FREE_CONNECTION_LIMIT}つまで無料プランに含まれます。
					</p>
				{/if}
				<Start github={data.config.github} google={data.googleLoginReady} />
			</div>

			<figure class="preview panel">
				<figcaption>
					<span class="dots"><i></i><i></i><i></i></span>
					日報の下書き
					<span class="tag">サンプル（架空のデータ）</span>
				</figcaption>
				<!-- 本番と同じ formatNippou を通した見本。手で書いた見本だと実物と違うものを見せることになる -->
				<pre>{data.sampleNippou}</pre>
			</figure>
		</section>

		<p class="tiny muted prose">
			埋まるのは<strong>「やったこと」まで</strong>です。コミットメッセージ・課題の件名・チャンネル名から作り、
			<strong>メッセージの本文は取得しません。</strong>「明日やること」「所感」は自分で書く欄として空けてあります。
		</p>

		<section class="whys">
			<div>
				<h2>書き忘れても後から作れる</h2>
				<p class="small muted">
					その日に書かなくても、ログは残っています。先週の分も先月の分も、あとからまとめて出せます。
				</p>
			</div>
			<div>
				<h2>インストール不要</h2>
				<p class="small muted">
					PC に常駐ソフトを入れる必要がありません。客先で監視エージェントを入れられない環境でも使えます。
				</p>
			</div>
			<div>
				<h2>稼働表も同じ材料から</h2>
				<p class="small muted">
					月末に出す稼働表（開始・終了・休憩・実働の月次表）も、同じログから Excel で出ます。日報と稼働表を別々に書く必要がなくなります。
				</p>
			</div>
			<div>
				<h2>下書きは人が直す前提</h2>
				<p class="small muted">
					出てくるのは推定値と材料です。提出前に本人が目で確認して直す、という分担にしています。
				</p>
			</div>
		</section>
	</div>
{:else if data.mode === 'connect'}
	<div class="stack">
		<h1>今日の日報</h1>
		<div class="panel body">
			<h2>まずサービスを1つ接続してください</h2>
			<p class="small muted">
				Slack や GitHub を繋ぐと、その活動時刻から今日の開始・終了・実働と、やったことの箇条書きを作ります。
				<strong>1つ繋げば作れます。</strong>
			</p>
			<div><a href="/connect" class="button">接続する</a></div>
		</div>

		<!--
			**見本を消してから接続を頼まない。**登録した直後にこの画面へ来る人が多く、
			LP で見た成果物が画面から消えると、何のために繋ぐのかが分からなくなる。
		-->
		<figure class="preview panel">
			<figcaption>
				<span class="dots"><i></i><i></i><i></i></span>
				繋ぐとこれが出ます
				<span class="tag">サンプル（架空のデータ）</span>
			</figcaption>
			<pre>{data.sampleNippou}</pre>
		</figure>
		<p class="tiny muted">
			埋まるのは<strong>「やったこと」まで</strong>です。「明日やること」「所感」は自分で書く欄として空けてあります。
		</p>
	</div>
{:else if data.mode === 'locked'}
	<div class="stack narrow">
		<h1>{data.date} の日報</h1>
		<div class="panel body">
			<h2>この日は無料プランの対象外です</h2>
			<p class="small muted">
				無料で作れるのは {data.freeFloor} 以降の月です。それより前の日報は Pro プランで作れます。
			</p>
			<div class="cluster">
				<a href="/pricing" class="button">料金を見る</a>
				<a href={dayHref(data.today)} class="button ghost">今日に戻る</a>
			</div>
		</div>
	</div>
{:else}
	<!-- 既定（1件ずつ）は URL に出さない。案件ごとにまとめているときだけ、日付を動かしても保つ -->
	{@const keepNotes = data.noteLevel === 'project' ? 'project' : undefined}
	<!-- 幅も高さも絞らない。日報は読んで直すものなので、本文が全部見えている状態が既定 -->
	<div class="stack">
		<div class="head">
			<div class="grow">
				<h1>{data.date}（{data.weekday}）の日報</h1>
				<p class="small muted">
					繋いだサービスの活動から、この日の稼働と「やったこと」を下書きにしました。
				</p>
			</div>
			<!-- 日付送り。3つ並ぶので繋げて1つの操作に見せる -->
			<div class="days">
				<a href={dayHref(data.prev, keepNotes)} class="button ghost">← 前日</a>
				{#if data.date !== data.today}
					<a href={dayHref(data.today, keepNotes)} class="button ghost">今日</a>
				{/if}
				{#if data.next}
					<a href={dayHref(data.next, keepNotes)} class="button ghost">翌日 →</a>
				{:else}
					<button class="ghost" disabled>翌日 →</button>
				{/if}
			</div>
		</div>

		<!-- 集計はストリーミングで後から届く。届くまで本文の場所に進行中を出す -->
		{#await data.body}
			<!--
				届く本文と同じ形のスケルトン。見出し・稼働の1行・箇条書き数行。
				aria-busy ではなく role="status" にする — Pico は aria-busy の要素に回る印を足して
				white-space: nowrap にするので、スケルトンの上に印が乗り、案内文も折り返さなくなる
			-->
			<div class="panel body" role="status">
				<div class="skeleton" style="height:1rem;width:10rem"></div>
				<div class="skeleton" style="height:0.8rem;width:4rem"></div>
				<div class="skeleton" style="height:1rem;width:18rem;max-width:100%"></div>
				<div class="skeleton" style="height:0.8rem;width:5rem"></div>
				<div class="skeleton" style="height:1rem;width:26rem;max-width:100%"></div>
				<div class="skeleton" style="height:1rem;width:30rem;max-width:100%"></div>
				<div class="skeleton" style="height:1rem;width:22rem;max-width:100%"></div>
				<!-- 回る印は「減らす」設定でも止めない。止めると固まったのと見分けがつかない (app.css) -->
				<p class="tiny muted cluster">
					<span class="spin unreduce-motion" aria-hidden="true"></span>
					<span>繋いだサービスから {data.date} の記録を集めています。</span>
				</p>
			</div>
		{:then body}
			{#each body.sourceErrors as e (e.kind)}
				<div class="note warn"><span>{e.kind}: {e.error}</span></div>
			{/each}
			<!-- 時間切れで途中までのソース。稼働表と同じく、黙って少なく出さない -->
			{#each body.pending as p (p.label)}
				<div class="note warn">
					<span>
						<strong>{p.label}</strong> は時間内に取り切れませんでした。
						{#if p.total > 0}
							作業項目 {p.total} 件のうち {p.done} 件の分だけで作っています。
						{:else}
							作業項目の一覧を読んでいる途中のため、この日報には入っていません。
						{/if}
						残りは裏で取り続けているので、少し（数分）待って開き直すと入ります。
					</span>
				</div>
			{/each}

			{#if body.failed}
				<div class="note err"><span>{body.failed}</span></div>
			{:else if body.text}
				<!-- 行数ぶんの高さにして中でスクロールさせない。長い行は折り返す -->
				<textarea class="draft" rows={body.text.split('\n').length + 1} readonly>{body.text}</textarea>
				<div class="cluster">
					<button onclick={() => body.text && copy(body.text)}>
						{copied ? 'コピーしました' : 'コピー'}
					</button>
					{#if data.noteLevel === 'detail'}
						<a href={dayHref(data.date, 'project')} class="button ghost">案件ごとにまとめる</a>
					{:else}
						<a href={dayHref(data.date)} class="button ghost">1件ずつ並べる</a>
					{/if}
				</div>
				<p class="tiny muted">
					「やったこと」はコミットメッセージ・課題の件名・チャンネル名です。メッセージの本文は取得していません。
					「明日やること」「所感」は自分で書く欄です。数字は推定なので、出す前に目で確認してください。
				</p>
			{:else}
				<div class="panel body">
					<h2>この日の活動が見つかりませんでした</h2>
					<p class="small muted">
						繋いだサービスにこの日の記録がありません。今日の分なら、活動が増えてから開き直してください。
					</p>
					<div><a href="/connect" class="button ghost">接続を確認する</a></div>
				</div>
			{/if}
		{/await}

		<p class="tiny muted">
			月の稼働表は <a href="/reports">稼働表</a> から。同じ材料で作ります。
		</p>
	</div>
{/if}

<style>
/* ---------- 日ごとの画面 ---------- */
.narrow {
	max-width: 36rem;
}
/* 3つの日付送りを繋げて1つの操作に見せる */
.days {
	display: flex;
	overflow: hidden;
	border: 1px solid var(--wl-base-300);
	border-radius: var(--pico-border-radius);
	background: var(--wl-surface);
}
.days > a,
.days > button {
	margin: 0;
	border-radius: 0;
	font-size: 0.875rem;
}
.days > a + a,
.days > a + button {
	border-left: 1px solid var(--wl-base-300);
}
/* 日報の本文。読んで直すものなので、地は白く行間は広めに */
.draft {
	width: 100%;
	border-radius: var(--pico-border-radius);
	background: var(--wl-surface);
	font-family: var(--pico-font-family-monospace);
	font-size: 0.85rem;
	line-height: 1.9;
	resize: vertical;
}
</style>
