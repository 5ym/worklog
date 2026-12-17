<script lang="ts">
	import { onMount } from 'svelte';
	import type { PageProps } from './$types';
	import { page } from '$app/state';
	import type { SourceKind } from '#lib/worklog/entitlement.js';
	import { PRO_PRICE_JPY_INCL_TAX } from '#lib/pricing.js';
	import { submitting } from '#lib/submitting.js';

	let { data, form }: PageProps = $props();

	// 到達率の記録。load ではなくここから送る（load は hover の先読みでも走るため）。
	// 失敗しても画面には出さない。計測のために連携の操作を邪魔しない。
	onMount(() => {
		void fetch('/connect/seen', { method: 'POST' }).catch(() => {});
	});

	// GitHub App のインストールはフォーム送信ではなく往復リダイレクトなので、
	// 結果はクエリで戻ってくる。form の結果とは別経路になる。
	const GITHUB_ERRORS: Record<string, string> = {
		pro: 'GitHub 連携は Pro プランの機能です。',
		unconfigured: 'GitHub App がまだ設定されていません。運営にお問い合わせください。',
		state: 'インストールの照合に失敗しました。もう一度やり直してください。',
		cancelled: 'インストールが完了しませんでした。'
	};
	const ghQueryError = $derived.by(() => {
		const raw = page.url.searchParams.get('github_error');
		return raw ? (GITHUB_ERRORS[raw] ?? raw) : null;
	});
	const ghQueryOk = $derived(page.url.searchParams.get('github') === 'connected');

	const JIRA_ERRORS: Record<string, string> = {
		pro: '無料プランで繋げる連携は1つまでです。',
		unconfigured: 'Jira の OAuth がまだ設定されていません。運営にお問い合わせください。',
		state: '認可の照合に失敗しました。もう一度やり直してください。',
		cancelled: '認可が完了しませんでした。',
		nosite: '認可されたサイトがありませんでした。サイトを選び直してください。'
	};
	const jiraQueryError = $derived.by(() => {
		const raw = page.url.searchParams.get('jira_error');
		return raw ? (JIRA_ERRORS[raw] ?? raw) : null;
	});
	const jiraQueryOk = $derived(page.url.searchParams.get('jira') === 'connected');

	const SLACK_ERRORS: Record<string, string> = {
		pro: '無料プランで繋げる数を超えています。',
		unconfigured: 'Slack の OAuth がまだ設定されていません。下の手動の手順で接続できます。',
		state: '認可の照合に失敗しました。もう一度やり直してください。',
		cancelled: '認可が完了しませんでした。'
	};
	const slackQueryError = $derived.by(() => {
		const raw = page.url.searchParams.get('slack_error');
		return raw ? (SLACK_ERRORS[raw] ?? raw) : null;
	});
	const slackQueryOk = $derived(page.url.searchParams.get('slack') === 'connected');

	const GOOGLE_ERRORS: Record<string, string> = {
		pro: '無料プランで繋げる数を超えています。',
		unconfigured: 'Google の OAuth がまだ設定されていません。運営にお問い合わせください。',
		state: '認可の照合に失敗しました。もう一度やり直してください。',
		cancelled: '認可が完了しませんでした。'
	};
	const googleQueryError = $derived.by(() => {
		const raw = page.url.searchParams.get('google_error');
		return raw ? (GOOGLE_ERRORS[raw] ?? raw) : null;
	});
	const googleQueryOk = $derived(page.url.searchParams.get('google') === 'connected');

	const errorFor = (kind: string) =>
		form && 'error' in form && form.kind === kind ? form.error : null;
	const successFor = (kind: string) =>
		form && 'ok' in form && form.ok && form.kind === kind
			? 'disconnected' in form && form.disconnected
				? '接続を解除しました。'
				: '接続しました。'
			: null;

	const fmtDate = (sec: number) => new Date(sec * 1000).toLocaleString('ja-JP');

	/*
	 * 接続のフォームは use:submitting で送る。トークンを外部 API で確かめるので数秒かかり、
	 * 素の POST だと押しても画面が変わらず二度押しされる。押したボタンで回し、
	 * 結果（alerts）はその場に出る。解除と要望は一瞬で終わるので素の POST のまま
	 */
</script>

<!--
	サービスの見出し。**繋がっているかどうかが一目で分かる形にそろえる。**
	9つ並ぶので、名前・一言・状態の位置が節ごとに違うと、上から探すのに毎回読み直すことになる。
	mark はサービスの頭文字。ロゴは配布条件がそれぞれ違うので置かない。
-->
{#snippet shead(kind: SourceKind, mark: string, name: string, about: string, proLockable = true)}
	<div class="shead">
		<span class="mark {kind}" aria-hidden="true">{mark}</span>
		<div class="grow">
			<h2>{name}</h2>
			<p class="tiny muted">{about}</p>
		</div>
		{#if data.connections[kind].length}
			<span class="tag ok">
				接続済み{data.connections[kind].length > 1 ? ` ${data.connections[kind].length}件` : ''}
			</span>
		{:else if proLockable && !data.canAdd}
			<span class="tag pro">Pro</span>
		{/if}
	</div>
{/snippet}

{#snippet proLock(label: string)}
	<div class="dashed">
		<p class="small"><strong>無料プランで繋げる連携は{data.connectionLimit}つまでです</strong></p>
		<p class="tiny muted">
			いまは{data.connectionCount}つ繋がっています。{label} を足すと活動の空白が埋まり、休憩の誤判定が減ります。
			掛け持ちで常駐先ごとにワークスペースが分かれている場合も、Pro なら全部まとめて1枚の稼働表にできます。
		</p>
		<div class="cluster up">
			<form method="POST" action="/billing/checkout">
				<input type="hidden" name="next" value="/connect" />
				<button type="submit" class="mini">
					Pro にする（¥{PRO_PRICE_JPY_INCL_TAX.toLocaleString('ja-JP')}/月）
				</button>
			</form>
			<a href="/pricing" class="tiny">料金の詳細</a>
		</div>
	</div>
{/snippet}

{#snippet alerts(kind: string)}
	{#if errorFor(kind)}<div class="note err">{errorFor(kind)}</div>{/if}
	{#if successFor(kind)}<div class="note ok">{successFor(kind)}</div>{/if}
{/snippet}

<!--
	接続済みの一覧。1ソースに複数の接続を持てるので、ソースごとに形の違う定義リストではなく
	「見出し / 補足 / 解除」の同じ行を並べる。サーバー側で meta を2つの文字列に潰してある。
-->
{#snippet connections(kind: SourceKind)}
	{#if data.connections[kind].length}
		<ul class="conns">
			{#each data.connections[kind] as c (c.id)}
				<li>
					<span class="name">{c.detail}</span>
					{#if c.sub}<span class="tiny muted">{c.sub}</span>{/if}
					<span class="tiny faint nums">{fmtDate(c.updatedAt)}</span>
					<div class="grow"></div>
					<form method="POST" action="?/disconnect">
						<input type="hidden" name="kind" value={kind} />
						<input type="hidden" name="id" value={c.id} />
						<button type="submit" class="danger mini">解除</button>
					</form>
				</li>
			{/each}
		</ul>
	{/if}
{/snippet}

<svelte:head>
	<title>連携の設定 — worklog</title>
</svelte:head>

<div class="stack">
	<div class="head">
		<div class="grow">
			<h1>連携の設定</h1>
			<p class="small muted">
				繋いだサービスの活動時刻から稼働表を作ります。<strong>1つでも繋げば作れます。</strong>
				複数繋ぐほど活動の空白が埋まり、休憩の誤判定が減ります{data.earlyAccess
					? '（早期利用期間中はいくつでも繋げます）'
					: `（無料プランで繋げるのは${data.connectionLimit}つまでです）`}。
			</p>
		</div>
		{#if data.earlyAccess}
			<span class="tag info">早期利用期間・全機能開放中</span>
		{:else}
			<span class="tag {data.plan === 'pro' ? 'pro' : ''}">
				{data.plan === 'pro' ? 'Pro' : 'Free'}
			</span>
		{/if}
	</div>

	<!--
		**承認が要るかどうかを、カードを開く前に見せる。**

		会社のアカウントで来た人にとって、上から順の Slack と GitHub はどちらも
		ワークスペース / org の管理者承認になりうる。そこで詰まると、個人のキーだけで
		完結する繋ぎ方が下にあることに気づかないまま帰ることになる。
		実際に、登録した直後にこの画面へ来てそのまま戻らなかった人がいる。

		リンク先は同じページの中なので、先読みは走らない。
	-->
	<section class="dashed guide">
		<h2>会社のアカウントで使う場合</h2>
		<div class="two">
			<div>
				<p class="small"><strong>個人設定のキーだけで繋げます</strong></p>
				<p class="tiny muted">
					自分で発行したキーを貼るだけなので、<strong>管理者の承認は要りません。</strong>
				</p>
				<div class="jump tiny">
					<a href="#gitlab">GitLab</a>
					<a href="#backlog">Backlog</a>
					<a href="#redmine">Redmine</a>
					<a href="#openproject">OpenProject</a>
					<a href="#plane">Plane</a>
				</div>
			</div>
			<div>
				<p class="small"><strong>組織の設定によっては承認になります</strong></p>
				<p class="tiny muted">
					アプリのインストールや認可を組織側が制限している場合、承認待ちになります。
					<strong>Slack は承認待ちになっても、内部アプリを自作する手順なら繋げます。</strong>
				</p>
				<div class="jump tiny">
					<a href="#slack">Slack</a>
					<a href="#github">GitHub</a>
					<a href="#jira">Jira</a>
					<a href="#google">Google ドライブ</a>
				</div>
			</div>
		</div>
	</section>

	<!-- ========== Slack ========== -->
	<section id="slack" class="panel body src">
		{@render shead('slack', 'S', 'Slack', '自分の投稿時刻', false)}

		{@render alerts('slack')}
		{#if slackQueryError}<div class="note err">{slackQueryError}</div>{/if}
		{#if slackQueryOk}<div class="note ok">接続しました。</div>{/if}

		{@render connections('slack')}

		{#if data.slackOAuthReady && data.canAdd}
			<!--
				OAuth（配布アプリ）が近道。ただし「承認済みアプリのみ許可」のワークスペースでは
				管理者承認になるので、内部アプリを自作する手動の手順も下に残す（0001）。
			-->
			<div>
				<a href="/connect/slack/install" data-sveltekit-reload class="button">Slack に接続する</a>
			</div>
			<p class="tiny muted">
				認可画面でワークスペースを選んで「許可する」だけで繋がります。要求する権限は
				<code>search:read</code>（自分の検索）ひとつです。
				ワークスペースの設定によっては管理者の承認待ちになります。その場合は下の手動の手順なら
				すぐ繋げることがあります（内部アプリは承認の対象外のため）。
			</p>
		{/if}

		<details
			class="fold"
			open={!data.connections.slack.length && !data.slackOAuthReady}
		>
			<summary>
				{data.slackOAuthReady
					? '手動で接続する（自分のワークスペースにアプリを作る）'
					: data.connections.slack.length
						? '別のワークスペースを追加する'
						: '接続手順（1〜2分）'}
			</summary>
			<div class="inner">
				<ol class="steps small">
					<li>
						<a href={data.slackAppCreateUrl} target="_blank" rel="noopener noreferrer"
							><strong>worklog アプリを作成する</strong></a
						>
						を開きます（新しいタブ）。設定はこちらで入力済みです。
					</li>
					<li>
						<strong>Step 1 of 2</strong>: 稼働表を作りたいワークスペースを選んで
						<strong>Next</strong>。<br />
						<strong>Step 2 of 2</strong>: 内容を確認して <strong>Create and Install</strong>。
						<div class="note warn">
							<div>
								<strong>ここで「Installation was not completed」と赤く出ますが、正常です。</strong>
								アプリの作成自体は成功しているので、
								<a href="https://api.slack.com/apps" target="_blank" rel="noopener noreferrer"
									>アプリ一覧</a
								>
								を再読み込みして <strong>worklog</strong> を開いてください。
								<p class="tiny muted">
									worklog は bot を持たない（ユーザー権限の <code>search:read</code> だけの）アプリなので、
									Slack の「作成とインストールを一度に行う」導線がインストールする対象を見つけられず、
									失敗として表示されます。
								</p>
							</div>
						</div>
					</li>
					<li>
						左メニューの <strong>OAuth &amp; Permissions</strong> を開きます。
						<div class="note err">
							<div>
								ページ上部の <strong>token rotation</strong> の <strong>Opt In</strong> は
								<strong>押さないでください。</strong>
								<code>Recommended</code> と書かれていますが、有効にするとトークンが短時間で失効するようになり、
								worklog の連携が切れます。その下の <strong>PKCE</strong> も不要です。
							</div>
						</div>
					</li>
					<li>
						<strong>Install to （ワークスペース名）</strong> を押し、同意画面で
						<strong>Allow</strong>。
						<p class="tiny muted">
							要求する権限は <code>search:read</code>（自分の検索）ひとつだけです。
							トークンはインストールの結果として発行されるので、この手順は省けません。
						</p>
					</li>
					<li>
						同じページに出てくる <strong>User OAuth Token</strong>（<code>xoxp-</code> で始まる）を
						コピーして、下の欄に貼り付けます。
						<p class="tiny muted">
							Bot User OAuth Token（<code>xoxb-</code>）ではありません。検索 API はユーザートークン専用です。
						</p>
					</li>
				</ol>

				<form method="POST" action="?/slack" class="stack tight" use:submitting>
					<label class="field">
						<span class="lab">User OAuth Token</span>
						<input
							type="password"
							name="token"
							required
							autocomplete="off"
							placeholder="xoxp-..."
							class="mono"
						/>
					</label>
					<div><button type="submit">保存して接続</button></div>
				</form>

				<p class="tiny muted">
					<strong>インストールが管理者承認待ちになった場合:</strong>
					ワークスペースが「すべてのアプリに管理者承認を必須」に設定されています。承認を依頼する際は
					「稼働報告の作成用」「読み取り専用」「スコープは <code>search:read</code> ひとつ」と伝えてください。
				</p>
			</div>
		</details>
	</section>

	<!-- ========== GitHub ========== -->
	<section id="github" class="panel body src">
		{@render shead('github', 'G', 'GitHub', 'コミット時刻')}

		{@render alerts('github')}
		{#if ghQueryError}<div class="note err">{ghQueryError}</div>{/if}
		{#if ghQueryOk}<div class="note ok">接続しました。</div>{/if}

		{@render connections('github')}

		{#if !data.canAdd}
			{@render proLock('GitHub')}
		{:else if !data.githubAppReady}
			<div class="note warn"><span>GitHub App が未設定のため、いまは接続できません。</span></div>
		{:else}
			{#if !data.connections.github.length}
				<p class="small muted">
					worklog の GitHub App をインストールすると接続できます。トークンの発行やコピペは不要です。
					<strong>インストール時に対象のリポジトリを自分で選べます。</strong>
				</p>
				<p class="tiny muted">
					要求する権限はコンテンツとメタデータの<strong>読み取りのみ</strong>です。
					ログイン時の GitHub 認可とは別のアプリなので、ログイン側の権限は増えません。
				</p>
			{/if}
			<div>
				<a href="/connect/github/install" data-sveltekit-reload class="button">
					{data.connections.github.length
						? '別のアカウント / org に追加する'
						: 'GitHub App をインストールする'}
				</a>
			</div>
			<p class="tiny muted">
				<strong>GitHub だけだと実働は実際よりかなり短く出ます。</strong>
				コミットは作業の区切りに打つ点の記録なので、あいだの時間が休憩として抜けるためです。
				チャットや課題管理と併せて繋ぐと埋まります。
			</p>
			<p class="tiny muted">
				コミットは author の日時と committer の日時の<strong>両方</strong>を活動として数えます。
				rebase や amend をした場合、書いた時刻と入れ直した時刻のどちらも実際に作業していた時刻なので、
				片方だけにすると稼働が落ちます。
			</p>
		{/if}
	</section>

	<!-- ========== GitLab ========== -->
	<section id="gitlab" class="panel body src">
		{@render shead('gitlab', 'GL', 'GitLab', '本人の活動イベント')}

		{@render alerts('gitlab')}
		{@render connections('gitlab')}

		{#if !data.canAdd}
			{@render proLock('GitLab')}
		{:else}
			<details class="fold" open={!data.connections.gitlab.length}>
				<summary>
					{data.connections.gitlab.length ? '別のインスタンスを追加する' : '接続する'}
				</summary>
				<div class="inner">
					<p class="small muted">
						ユーザー設定 → アクセストークンでトークンを発行してください。個人に紐づくので管理者の承認は不要です。
						自ホストの場合はインスタンス URL を変更してください。
					</p>
					<div class="dashed">
						<p class="tiny"><strong>スコープは <code>read_user</code> だけで稼働表を作れます。</strong></p>
						<p class="tiny muted">
							<code>read_api</code> も付けると、稼働表の「作業の材料」にプロジェクト名が出ます。
							ただし <code>read_api</code> は<strong>すべてのグループとプロジェクトへの読み取り</strong>を含むので、
							広く渡したくなければ <code>read_user</code> のままで構いません（時間の集計は変わりません）。
						</p>
					</div>
					<form method="POST" action="?/gitlab" class="stack tight" use:submitting>
						<label class="field">
							<span class="lab">インスタンス URL</span>
							<input type="text" name="url" value="https://gitlab.com" placeholder="https://gitlab.com" />
						</label>
						<label class="field">
							<span class="lab">アクセストークン</span>
							<input
								type="password"
								name="token"
								required
								autocomplete="off"
								placeholder="glpat-..."
								class="mono"
							/>
						</label>
						<div><button type="submit">保存して接続</button></div>
					</form>
				</div>
			</details>
		{/if}
	</section>

	<!-- ========== Backlog ========== -->
	<section id="backlog" class="panel body src">
		{@render shead('backlog', 'B', 'Backlog', '課題コメント・更新などの行動履歴')}

		{@render alerts('backlog')}
		{@render connections('backlog')}

		{#if !data.canAdd}
			{@render proLock('Backlog')}
		{:else}
			<details class="fold" open={!data.connections.backlog.length}>
				<summary>
					{data.connections.backlog.length ? '別のスペースを追加する' : '接続する'}
				</summary>
				<div class="inner">
					<p class="small muted">
						Backlog の「個人設定 → API」で発行した API キーを使います。個人に紐づくキーなので管理者の承認は不要です。
					</p>
					<form method="POST" action="?/backlog" class="stack tight" use:submitting>
						<label class="field">
							<span class="lab">スペース</span>
							<input
								type="text"
								name="space"
								required
								value=""
								placeholder="example.backlog.com または example"
							/>
						</label>
						<label class="field">
							<span class="lab">API キー</span>
							<input type="password" name="apiKey" required autocomplete="off" class="mono" />
						</label>
						<div><button type="submit">保存して接続</button></div>
					</form>
				</div>
			</details>
		{/if}
	</section>

	<!-- ========== Jira ========== -->
	<section id="jira" class="panel body src">
		{@render shead('jira', 'J', 'Jira', '課題の変更履歴')}

		{@render alerts('jira')}
		{#if jiraQueryError}<div class="note err">{jiraQueryError}</div>{/if}
		{#if jiraQueryOk}<div class="note ok">接続しました。</div>{/if}

		{@render connections('jira')}

		{#if !data.canAdd}
			{@render proLock('Jira')}
		{:else}
			{#if data.jiraOAuthReady}
				<p class="small muted">
					Atlassian で認可すると接続できます。トークンの発行やコピペは不要です。
					<strong>認可はサイトごとに1回</strong>です。複数のサイトを使っている場合は、
					戻ってきてからもう一度押すと追加できます（既存の接続は消えません）。
				</p>
				<p class="tiny muted">
					要求する権限は課題とユーザー情報の<strong>読み取りのみ</strong>です。
					取得できるのは<strong>自分が担当者または報告者の課題への操作だけ</strong>で、
					読み取るのは変更履歴（いつ・どの項目を変えたか）です。<strong
						>コメントの本文は取得しません</strong
					>。
				</p>
				<div>
					<a href="/connect/jira/install" data-sveltekit-reload class="button">
						{data.connections.jira.length ? 'サイトを追加・変更する' : 'Atlassian で認可する'}
					</a>
				</div>
			{/if}

			<details
				class="fold"
				open={!data.connections.jira.length && !data.jiraOAuthReady}
			>
				<summary>
					{data.jiraOAuthReady
						? 'Data Center / Server を使っている場合（API トークン）'
						: data.connections.jira.length
							? '別のサイトを追加する'
							: '接続する'}
				</summary>
				<div class="inner">
					<p class="small muted">
						自ホストの Jira（Data Center / Server）は Atlassian の認可に対応していないので、
						<a
							href="https://id.atlassian.com/manage-profile/security/api-tokens"
							target="_blank"
							rel="noopener noreferrer">API トークン</a
						>
						を発行して、ログインに使っているメールアドレスと一緒に入力してください。
					</p>
					<p class="tiny muted">
						取得できるのは<strong>自分が担当者または報告者の課題への操作だけ</strong>です。
						また、読み取るのは変更履歴（いつ・どの項目を変えたか）で、<strong
							>コメントの本文は取得しません</strong
						>。
					</p>
					<form method="POST" action="?/jira" class="stack tight" use:submitting>
						<label class="field">
							<span class="lab">サイトの URL</span>
							<input type="text" name="url" required placeholder="https://example.atlassian.net" />
						</label>
						<label class="field">
							<span class="lab">メールアドレス（Atlassian アカウント）</span>
							<input type="email" name="email" required autocomplete="off" />
						</label>
						<label class="field">
							<span class="lab">API トークン</span>
							<input type="password" name="apiToken" required autocomplete="off" class="mono" />
						</label>
						<label class="field">
							<span class="lab">プロジェクトキーで絞り込む（任意・カンマ区切り）</span>
							<input type="text" name="projects" value="" placeholder="ABC, DEF" />
						</label>
						<div><button type="submit">保存して接続</button></div>
					</form>
				</div>
			</details>
		{/if}
	</section>

	<!-- ========== OpenProject ========== -->
	<section id="openproject" class="panel body src">
		{@render shead('openproject', 'OP', 'OpenProject', 'work package のコメント・更新')}

		{@render alerts('openproject')}
		{@render connections('openproject')}

		{#if !data.canAdd}
			{@render proLock('OpenProject')}
		{:else}
			<details class="fold" open={!data.connections.openproject.length}>
				<summary>
					{data.connections.openproject.length ? '別のインスタンスを追加する' : '接続する'}
				</summary>
				<div class="inner">
					<p class="small muted">
						アカウントページで発行した API キーを使います。取得できるのは自分が author / assignee の
						work package への活動だけです（他人の work package へのコメントは対象外）。
					</p>
					<form method="POST" action="?/openproject" class="stack tight" use:submitting>
						<label class="field">
							<span class="lab">インスタンス URL</span>
							<input
								type="text"
								name="url"
								required
								value=""
								placeholder="https://example.openproject.com"
							/>
						</label>
						<label class="field">
							<span class="lab">API キー</span>
							<input type="password" name="apiKey" required autocomplete="off" class="mono" />
						</label>
						<label class="field">
							<span class="lab">プロジェクト識別子で絞り込む（任意・カンマ区切り）</span>
							<input type="text" name="projects" value="" placeholder="my-project" />
						</label>
						<div><button type="submit">保存して接続</button></div>
					</form>
				</div>
			</details>
		{/if}
	</section>

	<!-- ========== Redmine ========== -->
	<section id="redmine" class="panel body src">
		{@render shead('redmine', 'R', 'Redmine', 'チケットの更新履歴')}

		{@render alerts('redmine')}
		{@render connections('redmine')}

		{#if !data.canAdd}
			{@render proLock('Redmine')}
		{:else}
			<details class="fold" open={!data.connections.redmine.length}>
				<summary>
					{data.connections.redmine.length ? '別のインスタンスを追加する' : '接続する'}
				</summary>
				<div class="inner">
					<p class="small muted">
						個人設定ページの右側に表示される API アクセスキーを使います。個人に紐づくので管理者の承認は不要です。取得できるのは自分が作成者または担当者のチケットへの操作だけです。
					</p>
					<form method="POST" action="?/redmine" class="stack tight" use:submitting>
						<label class="field">
							<span class="lab">インスタンス URL</span>
							<input
								type="text"
								name="url"
								required
								value=""
								placeholder="https://redmine.example.com"
							/>
						</label>
						<label class="field">
							<span class="lab">API キー</span>
							<input type="password" name="apiKey" required autocomplete="off" class="mono" />
						</label>
						<label class="field">
							<span class="lab">プロジェクト識別子で絞り込む（任意・カンマ区切り）</span>
							<input type="text" name="projects" value="" placeholder="my-project" />
						</label>
						<div><button type="submit">保存して接続</button></div>
					</form>
				</div>
			</details>
		{/if}
	</section>

	<!-- ========== Plane ========== -->
	<section id="plane" class="panel body src">
		{@render shead('plane', 'P', 'Plane', '作業項目の更新・コメント・作業時間')}

		{@render alerts('plane')}
		{@render connections('plane')}

		{#if !data.canAdd}
			{@render proLock('Plane')}
		{:else}
			<details class="fold" open={!data.connections.plane.length}>
				<summary>
					{data.connections.plane.length ? '別のワークスペースを追加する' : '接続する'}
				</summary>
				<div class="inner">
					<p class="small muted">
						プロフィール設定の「Personal Access Tokens」で発行したキーを使います。個人に紐づくので管理者の承認は不要です。取得できるのは自分が作成者または担当者の作業項目への操作だけです。
					</p>
					<form method="POST" action="?/plane" class="stack tight" use:submitting>
						<label class="field">
							<span class="lab">インスタンス URL（Plane Cloud なら https://app.plane.so）</span>
							<input
								type="text"
								name="url"
								required
								value=""
								placeholder="https://plane.example.com"
							/>
						</label>
						<label class="field">
							<span class="lab">ワークスペースの slug（URL の最初の部分。画面の URL を上に貼れば空でよい）</span>
							<input type="text" name="workspace" value="" placeholder="my-team" />
						</label>
						<label class="field">
							<span class="lab">API キー</span>
							<input type="password" name="apiKey" required autocomplete="off" class="mono" />
						</label>
						<label class="field">
							<span class="lab">プロジェクト識別子で絞り込む（任意・カンマ区切り）</span>
							<input type="text" name="projects" value="" placeholder="WEB, API" />
						</label>
						<div><button type="submit">保存して接続</button></div>
					</form>
				</div>
			</details>
		{/if}
	</section>

	<!-- ========== Google ドライブ ========== -->
	<section id="google" class="panel body src">
		{@render shead('google', 'D', 'Google ドライブ', 'ドキュメントを編集した時刻')}

		{@render alerts('google')}
		{#if googleQueryError}<div class="note err">{googleQueryError}</div>{/if}
		{#if googleQueryOk}<div class="note ok">接続しました。</div>{/if}

		{@render connections('google')}

		{#if !data.canAdd}
			{@render proLock('Google ドライブ')}
		{:else if data.googleOAuthReady}
			<p class="small muted">
				議事録や設計書を書いている時間は、コミットにもチャットにも残りません。
				<strong>資料を書く仕事が多い人ほど、ここを繋ぐと稼働表が埋まります。</strong>
			</p>
			<!--
				審査前であることは隠さない。認可の途中で赤い警告が出るので、
				知らないとそこで止まる。「正常です」と先に言っておく。
			-->
			<div class="note warn">
				<div>
					<p class="small">
						認可の途中で<strong>「このアプリは Google で確認されていません」</strong>と表示されます。
						<strong>そのまま進めて問題ありません</strong>（詳細 →
						「worklog（安全ではないページ）に移動」）。
					</p>
					<p class="tiny muted">
						Google の審査（年次の有料監査）を通していないためです。要求する権限は下記のとおり読み取りのみで、
						ファイルの中身は取得しません。
					</p>
				</div>
			</div>
			<p class="tiny muted">
				要求する権限は<strong>読み取りのみ</strong>で、<strong
					>ファイルの中身を読める権限は要求していません</strong
				>。取得するのはファイル名と、自分が編集した時刻だけです。
			</p>
			<div>
				<a href="/connect/google/install" data-sveltekit-reload class="button">
					{data.connections.google.length ? '繋ぎ直す' : 'Google で認可する'}
				</a>
			</div>
		{:else}
			<p class="small muted">準備中です。Google ドライブの連携は個別にご案内しています。</p>
		{/if}
	</section>

	<!-- 「使いたいサービスが無い」と気づくのはこの画面なので、受け口もここに置く -->
	<section class="panel body">
		<h2>繋ぎたいサービスがありませんか？</h2>
		<p class="small muted">
			使っているツールが一覧に無い場合は書いてください。要望の多いものから追加を検討します。
		</p>

		{#if form && 'requestError' in form && form.requestError}
			<div class="note err"><span>{form.requestError}</span></div>
		{/if}
		{#if form && 'requested' in form && form.requested}
			<div class="note ok"><span>ありがとうございます。受け取りました。</span></div>
		{/if}

		<form method="POST" action="?/sourceRequest" class="cluster end">
			<label class="field grow">
				<span class="lab">サービス名（一言でも構いません）</span>
				<input
					type="text"
					name="body"
					required
					maxlength={data.maxRequestLength}
					placeholder="例: Jira / Notion / GitLab / Google Chat"
				/>
			</label>
			<button type="submit" class="outline">送る</button>
		</form>
	</section>

	<p class="tiny muted">
		<strong>トークン・API キーの取り扱い:</strong> すべて暗号化して保存し、稼働表の生成時にのみ復号します。
		画面に再表示することはありません。いつでも接続解除で削除できます。
	</p>
</div>

<style>
/* ページ内リンクで飛んだときに、見出しがヘッダーの下に隠れないようにする */
.src {
	scroll-margin-top: calc(var(--wl-header-h) + 1rem);
}
.shead {
	display: flex;
	align-items: center;
	gap: 0.7rem;
}
.shead h2 {
	font-size: 1.05rem;
}
/*
	サービスの頭文字。ロゴは配布条件がそれぞれ違うので置かない。
	色を変えているのは、9つ並んだときに目で拾えるようにするため
*/
.mark {
	display: grid;
	width: 2.25rem;
	height: 2.25rem;
	flex: none;
	place-items: center;
	border-radius: 0.6rem;
	background: var(--wl-base-200);
	color: var(--wl-muted);
	font-size: 0.85rem;
	font-weight: 700;
	letter-spacing: -0.02em;
}
.mark.slack {
	background: #efe6f7;
	color: #6b3fa0;
}
.mark.github {
	background: #e7e9ee;
	color: #24292f;
}
.mark.gitlab {
	background: #fbeadf;
	color: #b5451d;
}
.mark.backlog {
	background: #e3f3ea;
	color: #1f7a4d;
}
.mark.jira {
	background: #e5edfb;
	color: #1d4ed8;
}
.mark.openproject {
	background: #e2eef6;
	color: #12608a;
}
.mark.redmine {
	background: #f9e6e4;
	color: #a33228;
}
.mark.plane {
	background: #e8eafc;
	color: #3f4bb8;
}
.mark.google {
	background: #e2f2f0;
	color: #0e7490;
}
/* 接続済みの行 */
.conns {
	display: flex;
	flex-direction: column;
	gap: 0;
	border: 1px solid var(--wl-base-300);
	border-radius: var(--pico-border-radius);
	padding: 0;
	list-style: none;
}
.conns li {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: 0.25rem 0.75rem;
	padding: 0.5rem 0.75rem;
	font-size: 0.875rem;
}
.conns li + li {
	border-top: 1px solid var(--wl-base-300);
}
.conns .name {
	font-weight: 700;
	overflow-wrap: anywhere;
}

/* 会社アカウントの案内 */
.guide h2 {
	font-size: 0.95rem;
}
.two {
	display: grid;
	gap: 1rem;
	margin-top: 0.75rem;
}
@media (width >= 40rem) {
	.two {
		grid-template-columns: 1fr 1fr;
	}
}
.jump {
	display: flex;
	flex-wrap: wrap;
	gap: 0.25rem 0.75rem;
	margin-top: 0.4rem;
}

/* 接続手順。番号を丸で出して、どこまでやったか目で追えるようにする */
.steps {
	display: flex;
	flex-direction: column;
	gap: 0.9rem;
	margin: 0;
	padding-left: 1.6rem;
}
.steps li::marker {
	color: var(--pico-primary);
	font-weight: 700;
}
.steps .note {
	margin-top: 0.4rem;
}
.steps p {
	margin-top: 0.25rem;
}

.up {
	margin-top: 0.6rem;
}
</style>
