<script lang="ts">
	import '../app.css';
	import { navigating, page, updated } from '$app/state';
	import { beforeNavigate } from '$app/navigation';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();

	/*
	 * デプロイをまたいで開きっぱなしのタブへの対策。
	 *
	 * ビルドのたびに JS チャンクのファイル名（ハッシュ）が変わるので、古い HTML を持った
	 * タブは存在しないファイルを取りに行き、クライアント側のルーティングが失敗する。
	 * 画面上は「リンクを押しても何も起きない」という形で出る。
	 *
	 * 2段構えにしてある。どちらもフルリロードに落として復帰させる:
	 *   1. version.json のポーリングで新版を検知していたら、次の遷移をフルリロードにする
	 *   2. 検知前にクリックされた場合の保険。Vite がチャンクの読み込み失敗で投げる
	 *      vite:preloadError を拾って1度だけリロードする
	 */
	beforeNavigate((nav) => {
		if (updated.current && !nav.willUnload && nav.to?.url) {
			nav.cancel();
			location.href = nav.to.url.href;
		}
	});

	$effect(() => {
		const onPreloadError = (e: Event) => {
			e.preventDefault();
			// 恒久的な失敗でリロードし続けないよう、1セッション1回に制限する
			if (sessionStorage.getItem('worklog_reloaded_for_update')) return;
			sessionStorage.setItem('worklog_reloaded_for_update', '1');
			location.reload();
		};
		window.addEventListener('vite:preloadError', onPreloadError);
		return () => window.removeEventListener('vite:preloadError', onPreloadError);
	});

	/*
	 * 画面上端のローディングバーは置かない。**待ち時間は待たせている当のものの場所に出す。**
	 *
	 * バーはどの操作でも同じ場所に同じものが出るだけで、何を待っているのかを伝えていなかった。
	 * 重いのは稼働表と日報の集計（外部 API を叩くので十数秒）だが、どちらも集計だけ後から流して
	 * 器を先に出しており（reports/[month]・nippou の +page.server.ts）、待つのは表の場所の
	 * スケルトンになっている。遷移そのものはすぐ終わるので、バーは一瞬光るだけだった。
	 * フォームの送信は navigating が立たないので、もともとバーの対象外。時間のかかるもの
	 * （連携の接続）は押したボタンで回す（#lib/submitting.ts）。
	 */

	// details 式のドロップダウンは自前で閉じないと開きっぱなしになる。
	// (フォーカス式に戻すと、blur で消えてログアウトのクリックが成立しなくなる — 下のコメント参照)
	let menu = $state<HTMLDetailsElement | null>(null);

	function closeMenu() {
		if (menu) menu.open = false;
	}

	// 枠外クリックで閉じる。中のクリックは触らない（ログアウトの送信を邪魔しないため）。
	function onWindowClick(e: MouseEvent) {
		if (!menu?.open) return;
		const target = e.target;
		if (target instanceof Node && !menu.contains(target)) closeMenu();
	}

	// リンク遷移した後も開いたままになるので、遷移が始まったら閉じる
	$effect(() => {
		if (navigating.to) closeMenu();
	});

	const here = (path: string) => (page.url.pathname === path ? 'page' : undefined);
</script>

<svelte:window
	onclick={onWindowClick}
	onkeydown={(e) => {
		if (e.key === 'Escape') closeMenu();
	}}
/>

<svelte:head>
	<!-- 稼働のセッションが休憩で区切られる形をそのまま図案にしている -->
	<link rel="icon" href="/favicon.svg" type="image/svg+xml" />
	<link rel="icon" href="/favicon-32.png" sizes="32x32" type="image/png" />
	<link rel="apple-touch-icon" href="/apple-touch-icon.png" />
	<meta name="theme-color" content="#1f2937" />
</svelte:head>

<div class="site">
	<header class="bar noprint">
		<!-- 上の細い帯。白い画面に1本だけ色を通す -->
		<div class="band"></div>
		<nav class="inner">
			<a href="/" class="logo">
				<!-- 絵文字は端末ごとに絵が変わるので、favicon.svg と同じ形を直に書く -->
				<svg viewBox="0 0 32 32" aria-hidden="true">
					<rect width="32" height="32" rx="7" fill="currentColor" />
					<rect x="6" y="6" width="20" height="7" rx="3.5" fill="#fff" />
					<rect x="6" y="19" width="13" height="7" rx="3.5" fill="#fff" />
				</svg>
				worklog
			</a>
			<span class="sub">下書き生成</span>

			{#if data.user && data.isAdmin}
				<!--
					管理リンクは左寄せにする。右側（連携・アカウント）は全員が使う並びなので、
					管理者にだけ項目が挟まると位置が変わって押し間違えるため。
					メニュー側にも置くと重複するので、出すのはここだけ。
				-->
				<a href="/admin" class="button ghost mini" aria-current={here('/admin')}>管理</a>
			{/if}

			<div class="grow"></div>

			{#if data.user}
				<a href="/nippou" class="button ghost" aria-current={here('/nippou')}>日報</a>
				<a href="/connect" class="button ghost" aria-current={here('/connect')}>連携</a>
				<!--
					フォーカスで開閉する dropdown は、中のボタンを押すと blur で閉じて
					要素が消え、クリックが成立しないことがある（ログアウトが効かなかった原因）。
					クリック駆動の details にしている。
				-->
				<details class="who" bind:this={menu}>
					<summary>
						{data.user.displayName ?? data.user.email ?? 'アカウント'}
					</summary>
					<ul>
						{#if data.user.email}
							<li class="mail">{data.user.email}</li>
						{/if}
						<li><a href="/account">アカウント</a></li>
						<li><a href="/pricing">料金</a></li>
						<!--
							ボタンは li の直下に置く。li > form > button にすると当たり判定が form 側に付き、
							ホバーの色は出るのにクリックが button へ届かない（＝押しても何も起きない）。
							form 属性で紐づければ、他の項目と同じ li > 要素 の形にできる。
						-->
						<li><button type="submit" form="logout-form">ログアウト</button></li>
					</ul>
				</details>
				<form id="logout-form" method="POST" action="/logout" hidden></form>
			{:else}
				<a href="/nippou" class="button ghost hide-sp" aria-current={here('/nippou')}>日報</a>
				<a href="/kadouhyou" class="button ghost hide-sp" aria-current={here('/kadouhyou')}>稼働表</a>
				<a href="/pricing" class="button ghost" aria-current={here('/pricing')}>料金</a>
				<a href="/login" class="button">ログイン</a>
			{/if}
		</nav>
	</header>

	<main class="inner">
		{@render children()}
	</main>

	<footer class="foot noprint">
		<div class="inner">
			<p class="tiny muted">
				生成される稼働表は活動ログからの<strong>推定値</strong>です。労務の正式記録ではなく、提出前に本人が確認する下書きとして使ってください。
			</p>
			<nav class="tiny">
				<a href="/pricing">料金</a>
				<a href="/terms">利用規約</a>
				<a href="/privacy">プライバシーポリシー</a>
				<a href="/legal">特定商取引法に基づく表記</a>
			</nav>
		</div>
	</footer>
</div>

<style>
.site {
	display: flex;
	min-height: 100vh;
	flex-direction: column;
}
.bar {
	position: sticky;
	top: 0;
	z-index: 20;
	border-bottom: 1px solid var(--wl-base-300);
	background: var(--wl-surface);
}
.band {
	height: 3px;
	background: linear-gradient(to right, var(--pico-primary), var(--wl-accent));
}
/* 中身の幅はここ1か所。稼働表の画面だけページ側で広げる */
.inner {
	width: 100%;
	max-width: var(--wl-width);
	margin-inline: auto;
	padding-inline: 1rem;
}
.bar .inner {
	display: flex;
	min-height: var(--wl-header-h);
	align-items: center;
	gap: 0.25rem;
	padding-block: 0.25rem;
}
main {
	display: flex;
	flex: 1 1 auto;
	flex-direction: column;
	padding-block: 1.75rem 2.5rem;
}
.logo {
	display: flex;
	align-items: center;
	gap: 0.45rem;
	color: inherit;
	font-size: 1.15rem;
	font-weight: 700;
	letter-spacing: -0.01em;
	text-decoration: none;
}
.logo svg {
	width: 1.6rem;
	height: 1.6rem;
	flex-shrink: 0;
	color: var(--pico-primary);
}
.sub {
	margin-left: 0.5rem;
	border-left: 1px solid var(--wl-base-300);
	padding-left: 0.5rem;
	color: var(--wl-muted);
	font-size: 0.75rem;
}

/* ---- アカウントのメニュー ---- */
.who {
	position: relative;
}
.who > summary {
	display: inline-flex;
	max-width: 11rem;
	align-items: center;
	gap: 0.3rem;
	border-radius: var(--pico-border-radius);
	padding: 0.4rem 0.7rem;
	min-height: 2.5rem;
	overflow: hidden;
	color: inherit;
	font-size: 0.925rem;
	font-weight: 600;
	white-space: nowrap;
	text-overflow: ellipsis;
	list-style: none;
	cursor: pointer;
}
.who > summary::-webkit-details-marker {
	display: none;
}
.who > summary::after {
	content: "";
	width: 0.4rem;
	height: 0.4rem;
	flex: none;
	border-right: 2px solid currentColor;
	border-bottom: 2px solid currentColor;
	transform: rotate(45deg) translate(-0.1rem, -0.1rem);
	opacity: 0.6;
}
.who > summary:hover {
	background: var(--wl-base-200);
}
.who > ul {
	position: absolute;
	top: calc(100% + 0.35rem);
	right: 0;
	z-index: 30;
	width: 14rem;
	border: 1px solid var(--wl-base-300);
	border-radius: var(--pico-border-radius);
	background: var(--wl-surface);
	box-shadow: 0 8px 24px rgb(20 26 40 / 0.14);
	padding: 0.3rem;
	list-style: none;
}
/*
	li には scoped class を付けない(:global)。ログアウトのボタンが「li の直下」に
	あることを e2e が素の HTML で見ており、class が付くと合わなくなる
*/
.who ul :global(li) {
	list-style: none;
}
.who ul :global(li.mail) {
	padding: 0.35rem 0.6rem;
	color: var(--wl-muted);
	font-size: 0.75rem;
	overflow-wrap: anywhere;
}
.who ul :global(li > a),
.who ul :global(li > button) {
	display: block;
	width: 100%;
	border: 0;
	border-radius: 0.4rem;
	background: transparent;
	padding: 0.5rem 0.6rem;
	color: inherit;
	font-size: 0.9rem;
	font-weight: 500;
	text-align: left;
	text-decoration: none;
}
.who ul :global(li > a:hover),
.who ul :global(li > button:hover) {
	background: var(--wl-base-200);
	color: inherit;
}

.foot {
	border-top: 1px solid var(--wl-base-300);
	background: var(--wl-surface);
	padding-block: 1.25rem;
}
.foot .inner {
	display: flex;
	flex-direction: column;
	gap: 0.6rem;
}
.foot nav {
	display: flex;
	flex-wrap: wrap;
	gap: 0.35rem 1rem;
}
.foot nav a {
	color: var(--wl-muted);
	text-decoration: none;
}
.foot nav a:hover {
	color: var(--pico-primary);
	text-decoration: underline;
}

/* 狭い画面ではヘッダーを1行に収める。畳むのは無くても辿れるものだけ */
@media (width < 34rem) {
	.sub,
	.hide-sp {
		display: none;
	}
	.logo {
		font-size: 1.05rem;
	}
}
</style>
