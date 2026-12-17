<script lang="ts">
	import type { PageProps } from './$types';
	import { fmtHM } from '#lib/worklog/dates.js';
	import { formatNippou } from '#lib/worklog/nippou.js';
	import type { DaySummary } from '#lib/worklog/summarize.js';
	import type { Report } from '#lib/server/report.js';
	import { PRO_PRICE_JPY_INCL_TAX } from '#lib/pricing.js';
	import '@sveti/blades/content/table';
	import '@sveti/blades/forms/input-datetime';
	import '@sveti/blades/components/modal';

	let { data }: PageProps = $props();

	// どのボタンで写したか。ボタンが複数あるので真偽値だと全部が「コピーしました」になる。
	let copied = $state<'times' | 'notes' | 'nippou' | null>(null);

	// 日報の下書き。行のボタンで開き、その日の分だけ見せる
	let nippou = $state<{ date: string; text: string } | null>(null);
	let nippouDialog: HTMLDialogElement | undefined = $state();

	function openNippou(s: DaySummary) {
		nippou = { date: s.date, text: formatNippou(s) };
		nippouDialog?.showModal();
	}

	// 接続を平らに並べる。掛け持ちの人が常駐先ごとに絞るための一覧。
	// 集計を待たずに出せるよう、report ではなく接続一覧と指定から作る。
	const allConnections = $derived(
		data.locked
			? []
			: Object.entries(data.connections).flatMap(([kind, list]) =>
					list.map((c) => ({
						id: c.id,
						label: data.sourceLabels[kind] ?? kind,
						detail: c.detail,
						// URL で絞っていなければ全部オン。絞っていれば選ばれたものだけ。
						used: data.params.connectionIds ? data.params.connectionIds.includes(c.id) : true
					}))
				)
	);

	/**
	 * コミットだけで作った稼働表かどうか。
	 *
	 * 実測（2026年6月）では GitHub 単体の月間実働が 9時間01分（43コミット）にしかならなかった。
	 * コミットは点なので、間隔がほぼ全て休憩の閾値を超えて実働がバッファ分に潰れる。
	 * 数字が実態より大きく短く出るので、黙って見せると誤解される。
	 */
	function isCommitOnly(report: Report): boolean {
		const used = report.sources.filter((s) => s.selected && s.count > 0);
		return used.length > 0 && used.every((s) => s.kind === 'github' || s.kind === 'gitlab');
	}

	// 残業の内訳。設定で有効にした人にだけ列と集計を出す（集計前でも設定から分かる）
	const showOvertime = $derived(!data.locked && Boolean(data.workRules.enabled));

	const DOW_LABELS = ['日', '月', '火', '水', '木', '金', '土'];

	function download(content: BlobPart, filename: string, mime: string) {
		const url = URL.createObjectURL(new Blob([content], { type: mime }));
		const a = document.createElement('a');
		a.href = url;
		a.download = filename;
		a.click();
		URL.revokeObjectURL(url);
	}

	/** 提出用の Excel。サーバー側で生成済みの base64 をバイト列に戻すだけ。 */
	function downloadXlsx(b64: string, filename: string) {
		const bin = atob(b64);
		const bytes = new Uint8Array(bin.length);
		for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
		download(bytes, filename, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
	}

	async function copyText(which: 'times' | 'notes' | 'nippou', tsv: string) {
		await navigator.clipboard.writeText(tsv);
		copied = which;
		// 別のボタンを押したあとに前のタイマーが表示を消さないよう、自分の分だけ戻す
		setTimeout(() => {
			if (copied === which) copied = null;
		}, 2000);
	}
</script>

<svelte:head>
	<title>{data.month} の稼働表 — worklog</title>
</svelte:head>

{#if data.locked}
	<!-- ========== paywall ========== -->
	<div class="stack narrow">
		<div>
			<h1>{data.month} は Pro の対象です</h1>
			<p class="small muted">
				無料プランで作れるのは <strong>{data.freeFloor} 以降</strong>（今月と先月）です。
				それより前の月にさかのぼるには Pro が必要です。
			</p>
		</div>

		<div class="panel body pro">
			<div class="cluster">
				<h2>Pro</h2>
				<span class="price">
					¥{PRO_PRICE_JPY_INCL_TAX.toLocaleString('ja-JP')}<span class="per">/月</span>
				</span>
				<span class="tiny muted">税込・いつでも解約できます</span>
			</div>
			<ul class="small">
				<li><strong>全期間の遡及</strong> — 溜まっている月をまとめて片付けられます</li>
				<li>
					<strong>連携を無制限に追加</strong> — ソースを足すほど活動の空白が埋まり、休憩の誤判定が減ります
				</li>
			</ul>

			<div class="cluster">
				<form method="POST" action="/billing/checkout">
					<input type="hidden" name="next" value={`/reports/${data.month}`} />
					<button type="submit">Pro にアップグレード</button>
				</form>
				<a href="/pricing" class="tiny">料金の詳細</a>
			</div>
		</div>

		<p class="small"><a href="/">先月の稼働表をつくる（無料）</a></p>
	</div>
{:else}
	<div class="stack">
		<!--
			集計はストリーミングで後から届く。届くまでは、これから出る表と同じ形のスケルトン。
			失敗しても表の場所に出すだけで、下の設定は触れる。
		-->
		{#await data.result}
			<!--
				aria-busy は付けない。Pico は aria-busy の要素に回る印を足したうえ white-space: nowrap に
				するので、囲みに付けると回る印が2つになり、下の案内文が狭い画面で折り返さなくなる。
				読み上げには案内文を role="status" で渡す
			-->
			<div class="stack">
				<div class="head">
					<div class="grow">
						<h1>{data.month} の稼働表</h1>
						<div class="skeleton" style="height:1rem;width:24rem;max-width:100%;margin-top:0.4rem"></div>
					</div>
					<a href="/" class="button ghost noprint">別の月</a>
				</div>
				<div class="note info" role="status">
					<span class="spin unreduce-motion" aria-hidden="true"></span>
					<span>各サービスの API から活動を集めています。活動の多い月は十数秒かかります。</span>
				</div>
				<div class="cluster">
					<div class="skeleton" style="height:2.5rem;width:11rem"></div>
					<div class="skeleton" style="height:2.5rem;width:9rem"></div>
					<div class="skeleton" style="height:2.5rem;width:8rem"></div>
					<div class="skeleton" style="height:2.5rem;width:8rem"></div>
				</div>
				<div class="panel body">
					{#each Array.from({ length: 10 }) as _, i (i)}
						<div class="cluster">
							<div class="skeleton" style="height:1rem;width:6rem"></div>
							<div class="skeleton" style="height:1rem;width:3rem"></div>
							<div class="skeleton" style="height:1rem;width:3rem"></div>
							<div class="skeleton" style="height:1rem;width:3rem"></div>
							<div class="skeleton grow" style="height:1rem"></div>
						</div>
					{/each}
				</div>
			</div>
		{:then r}
			{#if r.failed || !r.report}
				<div class="head">
					<h1 class="grow">{data.month} の稼働表</h1>
					<a href="/" class="button ghost noprint">別の月</a>
				</div>
				<div class="note err"><span>{r.failed}</span></div>
			{:else}
				{@const report = r.report}
				{@const overtime = report.overtime}
				{@const otByDate = new Map(overtime.days.map((d) => [d.date, d] as const))}
				{@const commitOnly = isCommitOnly(report)}
				<div class="head">
					<div class="grow">
						<h1>{report.params.month} の稼働表</h1>
						<p class="small muted nums">
							稼働 {report.totals.days}日 / 実働 {fmtHM(report.totals.workMin)} / 休憩 {fmtHM(
								report.totals.breakMin
							)}（{report.totals.breakCount}回） / 活動イベント {report.eventCount}件
						</p>
					</div>
					<a href="/" class="button ghost noprint">別の月</a>
				</div>

				<!-- ソースごとの取得結果。どのソースが効いているかは精度の判断に直結するので必ず出す。 -->
				<div class="cluster noprint">
					{#each report.sources as s (s.kind)}
						{#if !s.connected}
							<span class="tag dim">{data.sourceLabels[s.kind]}: 未接続</span>
						{:else if !s.entitled}
							<span class="tag pro">{data.sourceLabels[s.kind]}: Pro</span>
						{:else if !s.selected || s.usedConnections === 0}
							<span class="tag dim">{data.sourceLabels[s.kind]}: 除外</span>
						{:else}
							<span class="tag {s.error ? 'err' : 'ok'}">
								{data.sourceLabels[s.kind]}: {s.error ? '取得失敗' : `${s.count}件`}
								{#if s.pending}
									<span class="muted">（取得中 {s.pending.done}/{s.pending.total}）</span>
								{/if}
								{#if s.usedConnections < s.connectionCount}
									<span class="muted">（{s.usedConnections}/{s.connectionCount} 連携）</span>
								{/if}
								<!--
									待たされたときに、どれが原因かを本人が見て分かるようにする。
									速いソースまで秒数を出すと読みにくいので、目に付く長さのものだけ。
								-->
								{#if s.ms >= 5000}
									<span class="muted">{(s.ms / 1000).toFixed(0)}秒</span>
								{/if}
							</span>
						{/if}
					{/each}
					<a href="/connect" class="tiny">接続を追加</a>
				</div>

				{#each report.sources.filter((s) => s.error) as s (s.kind)}
					<div class="note warn noprint">
						<span><strong>{data.sourceLabels[s.kind]}</strong> の取得に失敗しました: {s.error}</span>
					</div>
				{/each}

				<!--
					時間切れで途中までのソース。取得は裏で続けているので、開き直すと埋まる。
					黙って少なく出すと「稼働が短い」の原因が分からないので、件数を出して言う。
				-->
				{#each report.sources.filter((s) => s.pending && !s.error) as s (s.kind)}
					<div class="note warn noprint">
						<span>
							<strong>{data.sourceLabels[s.kind]}</strong> は時間内に取り切れませんでした。
							{#if s.pending && s.pending.total > 0}
								作業項目 {s.pending.total} 件のうち {s.pending.done} 件の分だけで作っています。
							{:else}
								作業項目の一覧を読んでいる途中のため、この稼働表には入っていません。
							{/if}
							残りは裏で取り続けているので、少し（数分）待って開き直すと入ります。
						</span>
					</div>
				{/each}

				{#if commitOnly}
					<div class="note warn noprint">
						<span>
							<strong>コミットの記録だけで作っています。実働が実際よりかなり短く出ます。</strong>
							コミットは作業の区切りに打つ点の記録なので、あいだの時間が休憩として抜けます。
							チャットや課題管理を繋ぐと埋まります。
							<a href="/connect">連携を追加する</a>
						</span>
					</div>
				{/if}

				{#if report.truncated}
					<div class="note warn noprint">
						<span>
							Slack の検索結果が上限に達したため、一部の投稿を取り込めていません。稼働表が実際より短く出ている可能性があります。
						</span>
					</div>
				{/if}

				{#if report.params.sources.length === 0 || report.params.connectionIds?.length === 0}
					<!-- 全部チェックを外した状態。「活動が無い」と誤解させないよう別の文言にする -->
					<div class="note warn noprint">
						<span>
							使う連携が1つも選ばれていません。下の<strong>「推定の調整」</strong>で選んでください。
						</span>
					</div>
				{:else if report.summaries.length === 0}
					<div class="panel body">
						<h2>この月の活動が見つかりませんでした</h2>
						<ul class="small muted">
							<li>対象の月が合っているか</li>
							<li>Slack トークンに <code>search:read</code> スコープがあるか</li>
							<li>その月に稼働していたワークスペースが接続されているか</li>
						</ul>
						<div><a href="/connect" class="button">接続を確認する</a></div>
					</div>
				{:else}
					<!-- 出力の並び。**この画面の目的はここ**なので、表の上に置いて最初に目に入るようにする -->
					<div class="outs noprint">
						<button onclick={() => copyText('times', r.tsv)}>
							{copied === 'times' ? 'コピーしました' : '開始・終了・休憩をコピー'}
						</button>
						<button onclick={() => copyText('notes', r.notesTsv)}>
							{copied === 'notes' ? 'コピーしました' : '業務内容をコピー'}
						</button>
						<button
							class="outline"
							onclick={() =>
								download(
									r.tsv,
									`worklog-${report.params.month}-paste.tsv`,
									'text/tab-separated-values;charset=utf-8'
								)}
						>
							TSV をダウンロード
						</button>
						<button
							class="outline"
							onclick={() =>
								download(r.csv, `worklog-${report.params.month}.csv`, 'text/csv;charset=utf-8')}
						>
							CSV をダウンロード
						</button>
						<button
							class="outline"
							onclick={() => downloadXlsx(r.xlsxBase64, `worklog-${report.params.month}.xlsx`)}
						>
							Excel をダウンロード
						</button>
						<button class="outline" onclick={() => window.print()}>印刷 / PDF に保存</button>
					</div>
					<details class="fold noprint">
						<summary>貼り方・Excel・材料の説明</summary>
						<div class="inner">
							<p class="tiny muted">
								コピーはどちらも<strong>月の全日分が1行ずつ</strong>並ぶので、貼り先の1日目の行に貼れば日付が揃います（活動が無い日は空行）。
								<strong>開始・終了・休憩</strong>は3列、<strong>業務内容</strong>は1列です。常駐先の稼働表は時刻の列と作業内容の列が離れていることが多いので、
								<strong>別々に貼れるように分けています</strong>。業務内容は下の表の「作業の材料」から件数を除いて、<strong>1つのセルの中で箇条書き</strong>にしたものです。
								指定のテンプレートが無い場合は、<strong>Excel</strong>（整形済み・そのまま提出できる形）か<strong
									>印刷 / PDF</strong
								> をどうぞ。
							</p>
							<p class="tiny muted">
								<strong>作業の材料</strong>は既定で<strong>作業の単位ごと</strong>（チャンネル・リポジトリ・<strong
									>課題の件名</strong
								>・<strong>ファイル名</strong>）にまとめ、同じものは件数で束ねています。「1件ずつ」に切り替えると、コミットメッセージや課題番号つきの件名が1件ずつ出ます。
								頭にソース名を付けているのは、<code>UZone</code> だけでは GitHub なのか Backlog なのか読めないためです。
								どちらも稼働時間の計算には使っていません（メッセージの本文は取得していません）。CSV にも含まれます。
							</p>
						</div>
					</details>

					<div class="panel scroll-x">
						<table class="zebra sheet">
							<thead>
								<tr>
									<th>日付</th>
									<th>開始</th>
									<th>終了</th>
									<th class="num">休憩</th>
									<th class="num">実働</th>
									<th class="num">件数</th>
									<th>作業の材料</th>
									{#if showOvertime}
										<th class="num">所定内</th>
										<th class="num">法内残業</th>
										<th class="num">法定時間外</th>
										<th class="num">深夜</th>
										<th class="num">法定休日</th>
									{/if}
									<th>休憩時間帯</th>
									<th class="noprint"></th>
								</tr>
							</thead>
							<tbody>
								{#each report.summaries as s (s.date)}
									<tr>
										<td class="nowrap nums">{s.date}</td>
										<td class="nums">{s.start}</td>
										<td class="nums">{s.end}</td>
										<td class="num">{fmtHM(s.breakMin)}</td>
										<td class="num work">{fmtHM(s.workMin)}</td>
										<td class="num">{s.count}</td>
										<td class="notes tiny">
											<!--
												キーはソースと名前の組。名前だけだと、Slack の #worklog と GitHub の worklog が
												同じキーになってクライアント側のルーターごと落ちる。
											-->
											<!--
												nowrap にしない。課題の件名は長い（上限80文字）ので、折り返せないと
												セルを突き抜けて隣の列に重なる。件数だけは名前の末尾から離れないようにする。
											-->
											{#each s.notes as n (`${n.kind}\u0000${n.name}`)}
												<span class="bit">
													<!-- リポジトリ名だけでは GitHub なのか Backlog なのか読めない -->
													<span class="faint">{data.sourceLabels[n.kind]}</span>
									<span>{n.name}</span>
													{#if n.count > 1}<span class="muted">{n.count}件</span>{/if}
												</span>
											{/each}
											{#if s.notesOmitted}
												<span class="muted">ほか{s.notesOmitted}件</span>
											{/if}
										</td>
										{#if showOvertime}
											{@const ot = otByDate.get(s.date)}
											<td class="num">{fmtHM(ot?.scheduledMin ?? 0)}</td>
											<td class="num">{fmtHM(ot?.withinLegalMin ?? 0)}</td>
											<td class="num {ot?.statutoryMin ? 'work' : 'zero'}">
												{fmtHM(ot?.statutoryMin ?? 0)}
											</td>
											<td class="num {ot?.nightMin ? '' : 'zero'}">{fmtHM(ot?.nightMin ?? 0)}</td>
											<td class="num {ot?.holidayMin ? 'work' : 'zero'}">
												{fmtHM(ot?.holidayMin ?? 0)}
											</td>
										{/if}
										<td class="tiny muted nums">
											{s.breaks.map((b) => `${b.from}-${b.to}`).join(' / ')}
										</td>
										<td class="noprint">
											<button class="ghost mini" onclick={() => openNippou(s)}>日報</button>
										</td>
									</tr>
								{/each}
							</tbody>
							<tfoot>
								<tr>
									<th>合計</th>
									<th></th>
									<th></th>
									<th class="num">{fmtHM(report.totals.breakMin)}</th>
									<th class="num">{fmtHM(report.totals.workMin)}</th>
									<th class="num">{report.eventCount}</th>
									<th></th>
									{#if showOvertime}
										<th class="num">{fmtHM(overtime.totals.scheduledMin)}</th>
										<th class="num">{fmtHM(overtime.totals.withinLegalMin)}</th>
										<th class="num">{fmtHM(overtime.totals.statutoryMin)}</th>
										<th class="num">{fmtHM(overtime.totals.nightMin)}</th>
										<th class="num">{fmtHM(overtime.totals.holidayMin)}</th>
									{/if}
									<th></th>
									<th class="noprint"></th>
								</tr>
							</tfoot>
						</table>
					</div>
				{/if}

				{#if showOvertime && report.summaries.length > 0}
					<!--
						残業の内訳。**時間だけを出し、割増率も金額も出さない。**
						元の稼働時間が推定値なので、率を掛けた瞬間に「推定 × 1.25 = 請求額」に見えてしまう。
						経理に出す前に本人が時間を直せる形で止める。
					-->
					<div class="panel body">
						<div class="cluster">
							<h2>{report.params.month} の残業の内訳</h2>
							<span class="tag">
								所定 {fmtHM(overtime.rules.scheduledDailyMinutes)}/日・法定休日 {DOW_LABELS[
									overtime.rules.legalHolidayDow
								]}曜
							</span>
						</div>

						<div class="cards">
							<div class="card">
								<div class="tiny muted">所定内</div>
								<div class="big nums">{fmtHM(overtime.totals.scheduledMin)}</div>
							</div>
							<div class="card">
								<div class="tiny muted">法内残業（所定超・法定内）</div>
								<div class="big nums">{fmtHM(overtime.totals.withinLegalMin)}</div>
							</div>
							<div class="card">
								<div class="tiny muted">法定時間外（1日8時間・週40時間超）</div>
								<div class="big nums">{fmtHM(overtime.totals.statutoryMin)}</div>
							</div>
							<div class="card">
								<div class="tiny muted">深夜（22:00〜翌5:00）</div>
								<div class="big nums">{fmtHM(overtime.totals.nightMin)}</div>
								<div class="tiny faint">上の区分と重複します</div>
							</div>
							<div class="card">
								<div class="tiny muted">法定休日労働</div>
								<div class="big nums">{fmtHM(overtime.totals.holidayMin)}</div>
							</div>
							{#if overtime.rules.fixedOvertimeMinutes > 0}
								<div class="card {overtime.totals.beyondFixedMin > 0 ? 'over' : ''}">
									<div class="tiny muted">
										固定残業 {fmtHM(overtime.rules.fixedOvertimeMinutes)} との差
									</div>
									{#if overtime.totals.beyondFixedMin > 0}
										<div class="big nums">+{fmtHM(overtime.totals.beyondFixedMin)}</div>
										<div class="tiny muted">超過分</div>
									{:else}
										<div class="big nums">残り {fmtHM(overtime.totals.fixedRemainingMin)}</div>
										<div class="tiny muted">固定残業の範囲内</div>
									{/if}
								</div>
							{/if}
						</div>

						<p class="tiny muted">
							<strong>時間の内訳だけを出しています。割増率や金額は計算しません。</strong>
							元になる稼働時間が活動ログからの推定値なので、率を掛けた数字は請求根拠になりません。
							提出前に実際の勤務と照らして時間を直してください。
							変形労働時間制・フレックス・裁量労働には対応していません。
						</p>
					</div>
				{/if}
			{/if}
		{/await}

		<!-- 労務条件の設定。契約によって所定労働時間も法定休日も違うので、本人に決めてもらう。 -->
		<details class="fold noprint" open={Boolean(data.rulesFlag)}>
			<summary>
				残業の内訳
				{#if showOvertime}<span class="tag info">表示中</span>{/if}
			</summary>
			<div class="inner">
				{#if data.rulesFlag === 'saved'}
					<div class="note ok"><span>労務条件を保存しました。</span></div>
				{:else if data.rulesFlag === 'reset'}
					<div class="note info"><span>労務条件を既定に戻しました。</span></div>
				{/if}

				<form method="POST" action="/settings/work-rules" class="stack tight">
					<input type="hidden" name="next" value={`/reports/${data.month}`} />

					<label class="check">
						<input type="checkbox" name="enabled" value="1" checked={data.workRules.enabled} />
						残業の内訳を稼働表に出す
					</label>

					<div class="cluster end">
						<label class="field">
							<span class="lab">所定労働時間（分/日）</span>
							<input
								type="number"
								name="scheduled"
								min="0"
								max="1440"
								value={data.workRules.scheduledDailyMinutes}
								class="w8"
							/>
						</label>
						<label class="field">
							<span class="lab">法定休日の曜日</span>
							<select name="holidayDow">
								{#each DOW_LABELS as label, dow (dow)}
									<option value={dow} selected={data.workRules.legalHolidayDow === dow}>
										{label}曜
									</option>
								{/each}
							</select>
						</label>
						<label class="field">
							<span class="lab">固定残業（分/月・0 なら無し）</span>
							<input
								type="number"
								name="fixed"
								min="0"
								max="12000"
								value={data.workRules.fixedOvertimeMinutes}
								class="w8"
							/>
						</label>
						<button type="submit">保存</button>
					</div>
				</form>

				<form method="POST" action="/settings/work-rules">
					<input type="hidden" name="next" value={`/reports/${data.month}`} />
					<input type="hidden" name="reset" value="1" />
					<button type="submit" class="ghost">既定に戻す</button>
				</form>

				<p class="tiny muted">
					所定労働時間は契約上の1日の労働時間です（8時間とは限りません）。所定を超えても法定の
					1日8時間・週40時間の範囲なら<strong>法内残業</strong>、それを超えると<strong
						>法定時間外</strong
					>になります。週は日曜起算で数えます。法定休日の労働は時間外とは別枠として扱い、週40時間の計算にも入れません。
				</p>
			</div>
		</details>

		<!-- 推定パラメータの調整。既定値の妥当性は本人しか判定できないので、必ず触れるようにしておく。 -->
		<details class="fold noprint" open={Boolean(data.defaultsFlag)}>
			<summary>
				推定の調整
				{#if data.saved}<span class="tag info">既定を保存済み</span>{/if}
			</summary>
			<div class="inner">
				{#if data.defaultsFlag === 'saved'}
					<div class="note ok">
						<span>この設定を既定にしました。次回以降はこの値で生成します。</span>
					</div>
				{:else if data.defaultsFlag === 'reset'}
					<div class="note info"><span>既定値を元に戻しました。</span></div>
				{/if}

				<form method="GET" class="stack tight">
					<!-- チェックを外した項目は送られてこないので「全部外した」と「指定なし」を区別する -->
					<input type="hidden" name="connset" value="1" />

					{#if allConnections.length > 1}
						<div class="cluster">
							<span class="tiny muted">使う連携</span>
							{#each allConnections as c (c.id)}
								<label class="check">
									<input type="checkbox" name="conn" value={c.id} checked={c.used} />
									{c.label}<span class="tiny muted">{c.detail}</span>
								</label>
							{/each}
						</div>
						<p class="tiny muted">
							常駐先ごとにワークスペースが分かれている場合は、ここで絞ると常駐先ごとの稼働表になります。
						</p>
					{/if}

					<div class="cluster end">
						<label class="field">
							<span class="lab">休憩とみなす無活動（分）</span>
							<input
								type="number"
								name="break"
								min="0"
								max="1440"
								value={data.params.breakMinutes}
								class="w8"
							/>
						</label>
						<label class="field">
							<span class="lab">セッションごとの対応時間バッファ（分）</span>
							<input
								type="number"
								name="perMsg"
								min="0"
								max="1440"
								value={data.params.perMsgMinutes}
								class="w8"
							/>
						</label>
						<label class="field">
							<span class="lab">作業の材料</span>
							<select name="notes">
								<option value="project" selected={data.params.noteLevel !== 'detail'}>作業ごと</option>
								<option value="detail" selected={data.params.noteLevel === 'detail'}>1件ずつ</option>
							</select>
						</label>
						<label class="field">
							<span class="lab">稼働日の始まり</span>
							<input type="time" name="dayStart" step="900" value={data.dayStartTime} class="w8" />
						</label>
						<label class="field">
							<span class="lab">タイムゾーン</span>
							<input type="text" name="tz" value={data.params.tz} class="w10" />
						</label>
						<button type="submit">再計算</button>
					</div>
				</form>

				<!-- 保存は別フォーム。GET で書き込むとリロードやブックマークで再保存されてしまう。 -->
				<div class="cluster">
					<form method="POST" action="/settings/defaults">
						<input type="hidden" name="next" value={`/reports/${data.month}`} />
						<input type="hidden" name="break" value={data.params.breakMinutes} />
						<input type="hidden" name="perMsg" value={data.params.perMsgMinutes} />
						<input type="hidden" name="tz" value={data.params.tz} />
						<input type="hidden" name="dayStart" value={data.dayStartTime} />
						<button type="submit" class="outline">この設定を既定にする</button>
					</form>
					{#if data.saved}
						<form method="POST" action="/settings/defaults">
							<input type="hidden" name="next" value={`/reports/${data.month}`} />
							<input type="hidden" name="reset" value="1" />
							<button type="submit" class="ghost">既定を解除</button>
						</form>
					{/if}
				</div>

				<p class="tiny muted">
					{#if data.saved}
						あなたの既定は休憩 {data.saved.breakMinutes}分 / バッファ {data.saved.perMsgMinutes}分 / {data
							.saved.tz}（全体の既定は {data.globalDefaults.breakMinutes}分 / {data.globalDefaults
							.perMsgMinutes}分）。
					{:else}
						既定は休憩 {data.globalDefaults.breakMinutes}分 / バッファ {data.globalDefaults
							.perMsgMinutes}分 / {data.globalDefaults.tz}。
					{/if}
					<strong>稼働日の始まり</strong>より前の活動は前日の稼働として扱います（既定 5:00）。
					深夜まで働いた日が2日に割れるのを防ぐためで、24時を過ぎた時刻は 25:30 のように表示します。
					連続した活動の塊を「セッション」とし、指定した時間以上空いたら休憩として区切ります。
					各イベントには前後にバッファを足すので、活動が1件だけの日でも実働が0になりません。
					<strong>バッファはソースごとに重みが違います。</strong>
					コミットは作業の区切りに打つものなので手前を長く取り（既定の3倍・前寄り）、
					チャットの投稿は作業の途中に出るので前後対称にしています。
				</p>
			</div>
		</details>
	</div>
{/if}

<!--
	日報の下書き。稼働表の1行を日報の形に並べ直したもので、新しいデータは取らない。
	「明日やること」「所感」は空欄のまま。活動ログから作れるのは何をしたかまで。
-->
<!--
	背景を押しても閉じるようにする。素の <dialog> は showModal() でも背景クリックでは閉じない
	(daisyUI のときは .modal-backdrop の form がその役をしていた)。Esc は素で効く
-->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<dialog
	bind:this={nippouDialog}
	onclose={() => (nippou = null)}
	onclick={(e) => {
		if (e.target === nippouDialog) nippouDialog.close();
	}}
>
	{#if nippou}
		<article>
			<h3>{nippou.date} の日報の下書き</h3>
			<textarea rows="16" readonly>{nippou.text}</textarea>
			<p class="tiny muted">
				「やったこと」は稼働表の作業の材料と同じです。コミットメッセージや課題の件名を1件ずつ入れたいときは、
				設定の作業の材料を「1件ずつ」にしてから開いてください。「明日やること」「所感」は本人が書く欄です。
			</p>
			<div class="cluster right">
				<button onclick={() => nippou && copyText('nippou', nippou.text)}>
					{copied === 'nippou' ? 'コピーしました' : 'コピー'}
				</button>
				<form method="dialog"><button class="ghost">閉じる</button></form>
			</div>
		</article>
	{/if}
</dialog>

<style>
.narrow {
	max-width: 36rem;
}
.pro {
	border-color: var(--pico-primary);
}
.price {
	font-size: 1.5rem;
	font-weight: 700;
}
.price .per {
	font-size: 0.9rem;
	font-weight: 400;
}
.pro ul {
	margin: 0;
	padding-left: 1.2rem;
}
.pro li + li {
	margin-top: 0.3rem;
}

/* 出力の並び。ここがこの画面の目的なので、箱に入れて表より前に置く */
.outs {
	display: flex;
	flex-wrap: wrap;
	gap: 0.5rem;
	border: 1px solid var(--wl-base-300);
	border-radius: var(--pico-border-radius);
	background: var(--wl-surface);
	padding: 0.75rem;
}

/* ---- 稼働表の本体 ---- */
/*
 * 列が多いので、共通の最低幅(36rem)では材料と休憩時間帯が細くなりすぎて
 * 行が縦に伸びる。読める幅を確保して、狭い画面では横に送ってもらう
 */
.sheet {
	min-width: 56rem;
	margin: 0;
}
.sheet .work {
	font-weight: 700;
}
/* 0 の列は薄くする。埋まっている日を目で拾えるようにするため */
.sheet .zero {
	opacity: 0.4;
}
/* 材料の列。長い件名で時刻の列が潰れないよう上限を決める */
.notes {
	max-width: 26rem;
}
.notes .bit {
	margin-right: 0.5rem;
	overflow-wrap: anywhere;
}

/* 残業の内訳 */
.cards {
	display: grid;
	gap: 0.6rem;
	grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr));
}
.card {
	border: 1px solid var(--wl-base-300);
	border-radius: var(--pico-border-radius);
	padding: 0.7rem 0.8rem;
}
/* 固定残業を超えた月だけ色を付ける。ここだけは見落とすと請求に響く */
.card.over {
	border-color: var(--wl-warn);
	background: var(--wl-warn-bg);
}
.big {
	font-size: 1.35rem;
	font-weight: 700;
	line-height: 1.3;
}

/* 設定の入力欄。数値は短く、タイムゾーンだけ少し長く */
input.w8 {
	width: 8rem;
}
input.w10 {
	width: 10rem;
}

/* 日報の下書き（ダイアログ） */
dialog {
	border: 0;
	background: transparent;
	padding: 1rem;
}
dialog::backdrop {
	background: rgb(15 20 30 / 0.5);
}
dialog article {
	display: flex;
	width: min(36rem, 100%);
	flex-direction: column;
	gap: 0.75rem;
	margin: 0;
	border: 1px solid var(--wl-base-300);
	border-radius: var(--pico-border-radius);
	background: var(--wl-surface);
	padding: 1.1rem;
}
dialog textarea {
	width: 100%;
	background: var(--pico-background-color);
	font-family: var(--pico-font-family-monospace);
	font-size: 0.8rem;
	line-height: 1.8;
	resize: vertical;
}
.right {
	justify-content: flex-end;
}
</style>
