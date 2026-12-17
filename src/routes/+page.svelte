<script lang="ts">
	import type { PageProps } from './$types';
	import { SOURCES, SOURCE_LABELS } from '#lib/sources.js';
	import { FREE_CONNECTION_LIMIT, PRO_PRICE_JPY_INCL_TAX } from '#lib/pricing.js';
	import { fmtHM } from '#lib/worklog/dates.js';
	import Start from '#lib/components/Start.svelte';
	import '@sveti/blades/content/table';
	import '@sveti/blades/content/figure';
	import '@sveti/blades/forms/input-datetime';

	let { data }: PageProps = $props();

	/** 作業の材料に付けるソース名。`billing-api` だけでは GitHub なのか読めない。 */
	const SOURCE_LABEL = Object.fromEntries(SOURCES.map((x) => [x.kind, x.label]));

	const connected = $derived(
		data.connections ? data.sources.filter((s) => data.connections?.[s.kind].length) : []
	);
	// どれか1つでも繋がっていれば稼働表は作れる。Slack だけを条件にしない。
	const hasConnection = $derived(connected.length > 0);

	// 接続を平らに並べる（ソース名 + 接続先）。生成時の絞り込みに使う。
	const allConnections = $derived(
		data.connections
			? data.sources.flatMap((s) =>
					(data.connections?.[s.kind] ?? []).map((c) => ({
						id: c.id,
						label: s.label,
						detail: c.detail
					}))
				)
			: []
	);
</script>

<svelte:head>
	<title>worklog — 書かなくていい日報と稼働表</title>
	<meta
		name="description"
		content="Slack や GitHub の活動ログから、その日の日報と月末の稼働表の下書きを作ります。常駐エージェントのインストールは不要で、書き忘れた日や先月分も後から作れます。"
	/>
	<meta property="og:title" content="worklog — 書かなくていい日報と稼働表" />
	<meta
		property="og:description"
		content="常駐エージェント不要。活動ログだけを読んで、その日の日報と先月の稼働表の下書きを作ります。"
	/>
	<meta property="og:type" content="website" />
</svelte:head>

{#if data.deleted}
	<div class="note ok" style="margin-bottom:1.5rem">
		<span>アカウントと保存していたトークンをすべて削除しました。</span>
	</div>
{/if}

{#if !data.user}
	<!-- ========== ログイン前（LP） ========== -->
	<div class="lp">
		<section class="hero">
			<div class="pitch">
				<span class="eyebrow">常駐・業務委託の月末を軽くする</span>
				<h1>書かなくていい<br />日報と稼働表</h1>
				<p class="lead muted">
					{SOURCE_LABELS.join('・')} の活動ログから、その日の日報と、月末の稼働表の下書きを作ります。
					常駐エージェントのインストールは不要で、<strong>過去の日にも月にも遡って作れます</strong>。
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
			</div>

			<!--
				繋ぐ前に成果物を見せる。**本番と同じ summarize を通した見本**なので、
				実物と形が違うことはない（手で書いた表を置かない理由は worklog/sample.ts）。
			-->
			{#if data.sample}
				<figure class="preview panel">
					<figcaption>
						<span class="dots"><i></i><i></i><i></i></span>
						2026-06 の稼働表
						<span class="tag">サンプル</span>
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
											{#each s.notes.slice(0, 2) as n (`${n.kind}\u0000${n.name}`)}
												<span class="bit">
													<span class="faint">{SOURCE_LABEL[n.kind]}</span>
									<span>{n.name}</span>
												</span>
											{/each}
										</td>
									</tr>
								{/each}
							</tbody>
						</table>
					</div>
					<p class="tiny muted cap">
						休憩は「一定時間まったく活動が無かった区間」として推定します。日ごとの行はそのまま日報の下書きになります。
					</p>
				</figure>
			{/if}
		</section>

		<!-- 探していた言葉の画面へここで分かれる。見出しはそれぞれの LP と広告の見出しに揃えてある -->
		<section class="entries">
			<a href="/nippou" class="entry panel">
				<span class="when">毎日の</span>
				<h2>日報、書かずに作れます</h2>
				<p class="small muted">
					その日の開始・終了・実働と、やったことの箇条書き。書き忘れた日も後から作れます。
				</p>
				<span class="go">日報について →</span>
			</a>
			<a href="/kadouhyou" class="entry panel">
				<span class="when">月末の</span>
				<h2>先月の稼働表、今から作れます</h2>
				<p class="small muted">
					日別の開始・終了・休憩・実働の月次表を、提出用の Excel で。記録を取り始めていなくても作れます。
				</p>
				<span class="go">稼働表について →</span>
			</a>
		</section>

		<!-- 「何をさせられるのか」を先に見せる。連携で止まる人が多いので、重さを隠さない -->
		<section class="steps">
			<h2>使いはじめるまで</h2>
			<ol>
				<li>
					<span class="n">1</span>
					<div>
						<strong>ログインする</strong>
						<p class="small muted">Google か GitHub で。登録の手続きもカード登録もありません。</p>
					</div>
				</li>
				<li>
					<span class="n">2</span>
					<div>
						<strong>サービスを1つ繋ぐ</strong>
						<p class="small muted">
							GitHub は App を入れるだけ、Slack・GitLab・Backlog などは個人設定のキーを貼るだけ（1〜2分）。
						</p>
					</div>
				</li>
				<li>
					<span class="n">3</span>
					<div>
						<strong>日付か月を選ぶ</strong>
						<p class="small muted">
							すでに残っているログから遡って作るので、<strong>その場で先月分が出ます。</strong>
						</p>
					</div>
				</li>
			</ol>
		</section>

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
					事前の準備がなくても、すでに残っている API ログから過去の日や月を再構成します。
				</p>
			</div>
			<div>
				<h2>本文は読まない</h2>
				<p class="small muted">
					使うのは活動の時刻と、コミットメッセージ・課題の件名・チャンネル名だけ。メッセージの本文は取得しません。
				</p>
			</div>
		</section>
	</div>
{:else}
	<!-- ========== ログイン後 ========== -->
	<div class="stack">
		<!--
			ログイン後も日報と稼働表を同じ重さで並べる。入口を2つにしたのに、中に入ると
			稼働表しか無いのでは、日報で来た人がここで迷う。
		-->
		{#if hasConnection}
			<a class="today panel" href="/nippou">
				<div class="grow">
					<h2>今日の日報</h2>
					<p class="small muted">
						今日の開始・終了・実働と、やったことの箇条書き。前日以前にも送れます。
					</p>
				</div>
				<span class="button">今日の日報を開く</span>
			</a>
		{/if}

		<div class="head">
			<div class="grow">
				<h1>稼働表をつくる</h1>
				<p class="small muted">対象の月を選ぶと、その月の稼働表を生成します。</p>
			</div>
			{#if data.earlyAccess}
				<span class="tag info">早期利用期間・全機能開放中</span>
			{:else}
				<span class="tag {data.plan === 'pro' ? 'pro' : ''}">
					{data.plan === 'pro' ? 'Pro' : 'Free'}
				</span>
			{/if}
		</div>

		{#if !hasConnection}
			<div class="panel body">
				<h2>まずサービスを1つ接続してください</h2>
				<p class="small muted">
					どれか1つ繋げば稼働表を作れます。GitHub は App を入れるだけ、Slack は自分のワークスペースに
					worklog アプリを作ってトークンを登録します（所要 1〜2分）。
				</p>
				<div><a href="/connect" class="button">連携を設定する</a></div>
			</div>
		{:else}
			<div class="panel body make">
				<div class="cluster">
					{#each connected as s (s.kind)}
						<span class="tag ok">{s.label}</span>
					{/each}
					<div class="grow"></div>
					<a href="/connect" class="tiny">連携の設定</a>
				</div>

				<form method="GET" action="/reports" class="stack tight">
					<!--
						チェックを外した項目は送られてこないので、「全部外した」と「指定なし」を
						この hidden で区別する。無いと全部外した瞬間に全選択へ戻る。
					-->
					<input type="hidden" name="connset" value="1" />

					<div class="cluster end">
						<label class="field">
							<span class="lab">対象の月</span>
							<input
								type="month"
								name="month"
								value={data.defaultMonth}
								max={data.currentMonth}
								required
							/>
						</label>
						<button type="submit">稼働表を生成</button>
					</div>

					<!--
						接続単位で選ばせる。掛け持ちで常駐先ごとにワークスペースが分かれている人は、
						ここで絞れば常駐先ごとの稼働表になる。
					-->
					{#if allConnections.length > 1}
						<div class="cluster">
							<span class="tiny muted">使う連携</span>
							{#each allConnections as c (c.id)}
								<label class="check">
									<input type="checkbox" name="conn" value={c.id} checked />
									{c.label}<span class="tiny muted">{c.detail}</span>
								</label>
							{/each}
						</div>
					{/if}
				</form>

				{#if data.earlyAccess}
					<p class="tiny muted">
						早期利用期間中のため、<strong>どの月でも生成できます</strong>。
						正式リリース後は無料プランが今月と先月のみになります。
						<a href="/pricing">料金</a>
					</p>
				{:else if data.plan !== 'pro'}
					<p class="tiny muted">
						無料プランの対象は <strong>{data.freeFloor} 以降</strong>（今月と先月）です。
						それより前の月は Pro（¥{PRO_PRICE_JPY_INCL_TAX.toLocaleString('ja-JP')}/月）で作れます。
						<a href="/pricing">料金</a>
					</p>
				{/if}
			</div>
		{/if}

		{#if connected.length < data.sources.length}
			<div class="rest">
				<p class="small muted">未接続のソース（繋ぐほど休憩の誤判定が減ります）:</p>
				<ul class="small">
					{#each data.sources.filter((s) => !data.connections?.[s.kind].length) as s (s.kind)}
						<li>
							<strong>{s.label}</strong> <span class="muted">{s.description}</span>
							{#if !data.earlyAccess && data.plan !== 'pro' && !data.canAdd}
								<span class="tag pro">Pro</span>
							{/if}
						</li>
					{/each}
				</ul>
			</div>
		{/if}
	</div>
{/if}

<style>
/* ---------- LP ---------- */
/*
 * 見本の表は**横に送らせない**。LP で指を横に動かさせるのは重いので、
 * 狭い画面では材料の列を落として、時刻(これが売り物)だけを見せる
 */
.preview .scroll-x > table {
	min-width: 0;
}
@media (width < 48rem) {
	.preview th:last-child,
	.preview .notes {
		display: none;
	}
}
/* 選ぶ理由は3つなので3列。既定(app.css)は2列 */
@media (width >= 48rem) {
	.whys {
		grid-template-columns: repeat(3, 1fr);
	}
}
.work {
	font-weight: 700;
}
.notes .bit {
	margin-right: 0.5rem;
	overflow-wrap: anywhere;
}
/* 見本の下に付ける一言。表と地続きに見せる */
.cap {
	border-top: 1px solid var(--wl-base-300);
	padding: 0.6rem 0.75rem;
}

/* 入口の2枚。押せる箱なので、重ねたときに浮かせる */
.entries {
	display: grid;
	gap: 1rem;
}
@media (width >= 40rem) {
	.entries {
		grid-template-columns: 1fr 1fr;
	}
}
.entry {
	display: flex;
	flex-direction: column;
	gap: 0.4rem;
	padding: 1.25rem;
	color: inherit;
	text-decoration: none;
	transition:
		transform 0.12s,
		box-shadow 0.12s,
		border-color 0.12s;
}
.entry:hover {
	border-color: var(--pico-primary);
	box-shadow: 0 6px 18px rgb(20 26 40 / 0.1);
	transform: translateY(-2px);
	color: inherit;
}
.entry .when {
	color: var(--wl-muted);
	font-size: 0.78rem;
}
.entry h2 {
	font-size: 1.1rem;
}
.entry .go {
	margin-top: auto;
	padding-top: 0.5rem;
	color: var(--pico-primary);
	font-size: 0.875rem;
	font-weight: 700;
}

/* 使いはじめるまでの3手 */
.steps h2 {
	font-size: 1.1rem;
}
.steps ol {
	display: grid;
	gap: 1rem;
	margin-top: 1rem;
	padding: 0;
	list-style: none;
}
@media (width >= 48rem) {
	.steps ol {
		grid-template-columns: repeat(3, 1fr);
	}
}
.steps li {
	display: flex;
	gap: 0.75rem;
	border-top: 2px solid var(--wl-base-300);
	padding-top: 0.75rem;
}
.steps .n {
	display: grid;
	width: 1.75rem;
	height: 1.75rem;
	flex: none;
	place-items: center;
	border-radius: 999px;
	background: var(--pico-primary);
	color: var(--pico-primary-inverse);
	font-size: 0.85rem;
	font-weight: 700;
}
.steps strong {
	display: block;
	margin-bottom: 0.15rem;
}

/* ---------- ログイン後 ---------- */
.today {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: 1rem;
	padding: 1.1rem;
	color: inherit;
	text-decoration: none;
}
.today:hover {
	border-color: var(--pico-primary);
	color: inherit;
}
.today h2 {
	font-size: 1.05rem;
}
/* 月を選ぶ欄はこの画面の主役。入力欄を大きめに取る */
.make input[type="month"] {
	width: 11rem;
	font-size: 1rem;
}
.rest ul {
	margin-top: 0.35rem;
	padding-left: 1.2rem;
}
.rest li + li {
	margin-top: 0.2rem;
}
</style>
