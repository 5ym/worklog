<script lang="ts">
	import { DEFAULT_BREAK_MINUTES, DEFAULT_PER_MSG_MINUTES } from '#lib/worklog/entitlement.js';
	import type { PageProps } from './$types';
	import '@sveti/blades/content/table';

	let { data, form }: PageProps = $props();

	// 到達率の行。0006 の終了条件は「稼働表を生成した」の人数を見る。
	const funnelRows = $derived([
		{ label: '登録した', n: data.overview.funnel.users },
		{ label: '1つ以上連携した', n: data.overview.funnel.connected },
		{ label: '稼働表を生成した', n: data.overview.funnel.generated },
		{ label: '活動が1件以上あった', n: data.overview.funnel.withEvents }
	]);

	const pct = (n: number) =>
		data.overview.funnel.users ? Math.round((n / data.overview.funnel.users) * 100) : 0;

	const dt = (sec: number) => new Date(sec * 1000).toLocaleString('ja-JP');

	/** 環境変数由来か（login でもメールでも一致する）。こちらはフラグを外しても権限が残る。 */
	const allowlisted = (login: string | null, email: string | null) =>
		[login, email].some((v) => v && data.allowlistedIdentifiers.includes(v.toLowerCase()));
</script>

<svelte:head>
	<title>管理 — worklog</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<div class="stack">
	<div class="head">
		<div class="grow">
			<h1>管理</h1>
			<p class="small muted">
				要望と利用状況。<strong>資格情報は表示しません</strong>（復号する経路もありません）。
			</p>
		</div>
		<!--
			いま本番で制限が効いているかの表示。切り替えはここからできない（意図的）。
			知りたいのは「いまどうなっているか」であって、web から切り替えたいわけではない。
		-->
		<div class="flag panel">
			<div class="tiny muted">プラン制限</div>
			{#if data.enforcePlanLimits}
				<div class="val">適用中</div>
			{:else}
				<div class="val early">早期利用期間（未適用）</div>
			{/if}
			<div class="tiny faint">切り替えは <code>ENFORCE_PLAN_LIMITS</code>（デプロイ）</div>
		</div>
	</div>

	<!-- 概要 -->
	<div class="stats">
		<div class="panel">
			<div class="tiny muted">ユーザー</div>
			<div class="big nums">{data.overview.users}</div>
		</div>
		<div class="panel">
			<div class="tiny muted">Pro</div>
			<div class="big nums">{data.overview.pro}</div>
			<div class="tiny faint nums">Stripe 顧客 {data.overview.withStripe}</div>
		</div>
		<div class="panel">
			<div class="tiny muted">既定を保存した人</div>
			<div class="big nums">{data.overview.settingsSaved}</div>
		</div>
	</div>

	<!--
		到達率。0006 の終了条件（生成した人が30人）はここの「生成した」を見る。
		一番見たいのは「生成した」と「活動があった」の差で、そこが厚いなら
		宣伝より先に精度か連携の説明を直すべきという判断になる。
	-->
	<section class="panel body">
		<h2>到達率</h2>
		<!--
			表のまま出す。**列は 名前 / 人数 / 割合 の3つから増やさない**
			(e2e が表の行として読んでいる)。棒は名前のセルの地に敷くだけにする
		-->
		<table class="funnel">
			<tbody>
				{#each funnelRows as row (row.label)}
					<tr>
						<td class="lbl" style="--p:{pct(row.n)}%">{row.label}</td>
						<td class="num strong">{row.n}</td>
						<td class="num tiny muted">{pct(row.n)}%</td>
					</tr>
				{/each}
			</tbody>
		</table>
		<p class="tiny muted">
			生成の総回数 {data.overview.funnel.runs}（同じ人の再計算も含む）。
			<strong>「稼働表を生成した」が30人</strong>に達したら、プラン制限の適用を検討する（0006）。
			生成したのに活動が0件の人が多いなら、宣伝より先に連携の説明か推定の精度を直す。
		</p>
	</section>

	<section class="panel body">
		<h2>接続されているソース</h2>
		{#if data.overview.connections.length === 0}
			<p class="small muted">まだありません。</p>
		{:else}
			<div class="cluster">
				{#each data.overview.connections as c (c.kind)}
					<span class="tag info nums">{c.kind}: {c.n}</span>
				{/each}
			</div>
		{/if}
	</section>

	<!-- 要望 -->
	<section class="panel body">
		<h2>繋ぎたいサービスの要望</h2>
		<p class="tiny muted">
			対応が済んだものは消す。<strong>残っている＝未対応</strong>という状態にしておく。
		</p>
		{#if form && 'requestError' in form && form.requestError}
			<div class="note err"><span>{form.requestError}</span></div>
		{/if}
		{#if form && 'requestDeleted' in form && form.requestDeleted}
			<div class="note ok"><span>要望を消しました。</span></div>
		{/if}
		{#if data.requests.length === 0}
			<p class="small muted">まだ届いていません。</p>
		{:else}
			<div class="scroll-x">
				<table class="zebra">
					<thead>
						<tr><th>内容</th><th>接続済み</th><th>送信者</th><th>日時</th><th></th></tr>
					</thead>
					<tbody>
						{#each data.requests as r (r.id)}
							<tr>
								<td class="body-cell">{r.body}</td>
								<td class="tiny">{r.connected || '—'}</td>
								<td class="tiny">{r.email ?? '—'}</td>
								<td class="tiny nowrap nums">{dt(r.createdAt)}</td>
								<td>
									<!--
										対応が済んだものを消していく。残っている＝未対応、という状態にする。
										取り消せないので確認を挟む（要望は本人にしか書けないもので、再取得できない）。
									-->
									<form
										method="POST"
										action="?/deleteRequest"
										onsubmit={(e) => {
											if (!confirm('この要望を消しますか？（元に戻せません）')) e.preventDefault();
										}}
									>
										<input type="hidden" name="id" value={r.id} />
										<button type="submit" class="danger mini">対応済み</button>
									</form>
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{/if}
	</section>

	<!-- paywall -->
	<section class="panel body">
		<h2>対象外の月を作ろうとした回数</h2>
		<p class="tiny muted">
			正式リリース時に無料枠の境界（今月＋先月）を決めるためのデータ。
			<code>enforced=0</code> は早期利用期間で通したもの。
		</p>
		{#if data.paywall.length === 0}
			<p class="small muted">まだありません。</p>
		{:else}
			<div class="cluster">
				{#each data.paywall as p (p.month)}
					<span class="tag nums">
						{p.month}: {p.n}{p.enforced ? '' : '（記録のみ）'}
					</span>
				{/each}
			</div>
		{/if}
	</section>

	<!-- 推定パラメータ -->
	<section class="panel body">
		<h2>推定パラメータの分布</h2>
		<p class="tiny muted">
			既定値（休憩{DEFAULT_BREAK_MINUTES}分 / バッファ{DEFAULT_PER_MSG_MINUTES}分）の妥当性を見る。設定に触っていない人は行が無い＝既定のまま。
			<strong>自動で既定値には反映しない</strong>（decisions/0007）。
		</p>
		{#if data.settings.length === 0}
			<p class="small muted">まだ誰も保存していません。</p>
		{:else}
			<div class="cluster">
				{#each data.settings as s (`${s.breakMinutes}-${s.perMsg}`)}
					<span class="tag nums">
						休憩{s.breakMinutes}分 / バッファ{s.perMsg}分: {s.n}人
					</span>
				{/each}
			</div>
		{/if}
	</section>

	<!-- ユーザー -->
	<section class="panel body">
		<h2>最近のユーザー</h2>

		{#if form && 'roleError' in form && form.roleError}
			<div class="note err"><span>{form.roleError}</span></div>
		{/if}
		{#if form && 'roleChanged' in form && form.roleChanged}
			<div class="note ok">
				<span>{form.granted ? '管理者にしました。' : '管理者権限を外しました。'}</span>
			</div>
		{/if}

		<div class="scroll-x">
			<table class="zebra">
				<thead>
					<tr>
						<th>メール</th><th>login</th><th>ログイン</th><th>プラン</th><th>接続</th><th>登録</th><th
							>管理者</th
						>
					</tr>
				</thead>
				<tbody>
					{#each data.users as u (u.id)}
						<tr>
							<td class="tiny">{u.email ?? '—'}</td>
							<td class="tiny">{u.login ?? '—'}</td>
							<!-- 何で入っているか。GitHub と Google が同じ人に紐づいたかがここで分かる -->
							<td class="tiny">{u.providers ?? '—'}</td>
							<td class="tiny">
								{u.plan}{u.subscriptionStatus ? `（${u.subscriptionStatus}）` : ''}
							</td>
							<td class="tiny">{u.kinds ?? '—'}</td>
							<td class="tiny nowrap nums">{dt(u.createdAt)}</td>
							<td class="nowrap">
								{#if allowlisted(u.login, u.email)}
									<span class="tag">環境変数</span>
								{:else if u.id === data.selfId}
									<span class="tag">自分</span>
								{:else}
									<form method="POST" action="?/role">
										<input type="hidden" name="userId" value={u.id} />
										<input type="hidden" name="grant" value={u.isAdmin ? '0' : '1'} />
										<button type="submit" class="mini {u.isAdmin ? 'danger' : 'outline'}">
											{u.isAdmin ? '外す' : '管理者にする'}
										</button>
									</form>
								{/if}
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	</section>
</div>

<style>
.flag {
	padding: 0.5rem 0.75rem;
}
.flag .val {
	font-size: 0.9rem;
	font-weight: 700;
}
.flag .early {
	color: var(--wl-info);
}

.stats {
	display: grid;
	gap: 0.75rem;
	grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr));
}
.stats .panel {
	padding: 0.85rem 1rem;
}
.big {
	font-size: 1.75rem;
	font-weight: 700;
	line-height: 1.2;
}

/*
	到達率は数字だけだと落ちている段が読めないので、名前のセルの地に割合ぶんの帯を敷く。
	セルを増やさないのは、この表を e2e が3列として読んでいるため
*/
.funnel {
	width: auto;
}
.funnel td {
	border-bottom: 0;
}
.funnel .lbl {
	min-width: 12rem;
	background: linear-gradient(to right, var(--wl-primary-bg) var(--p), transparent var(--p));
}
.funnel .strong {
	font-weight: 700;
}

/* 要望は本人が書いた文なので、改行をそのまま出す */
.body-cell {
	min-width: 12rem;
	white-space: pre-wrap;
}
</style>
