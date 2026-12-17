<script lang="ts">
	import { SOURCE_LABELS } from '#lib/sources.js';
	import { OPERATOR, field, missingOperatorFields } from '#lib/legal.js';
	import '@sveti/blades/content/table';

	const missing = missingOperatorFields();
</script>

<svelte:head>
	<title>プライバシーポリシー — worklog</title>
</svelte:head>

<article class="doc prose">
	<div>
		<h1>プライバシーポリシー</h1>
		<p class="tiny muted">最終改定日: {field(OPERATOR.updatedAt)}</p>
	</div>

	{#if missing.length}
		<div class="note warn">
			<span>
				事業者情報が未記入です（{missing.join('・')}）。<code>src/lib/legal.ts</code> を編集してください。
			</span>
		</div>
	{/if}

	<p>
		{field(OPERATOR.name)}（以下「当方」）は、{OPERATOR.serviceName}（以下「本サービス」）における
		個人情報の取り扱いについて、以下のとおり定めます。
	</p>

	<section>
		<h2>1. 取得する情報</h2>
		<h3>アカウント情報</h3>
		<ul>
			<li>GitHub のユーザー ID、表示名、メールアドレス、アバター画像の URL</li>
		</ul>
		<p class="tiny muted">
			ログイン時に GitHub へ要求している権限は <code>read:user</code> と <code>user:email</code> のみです。
			リポジトリの内容は取得しません。ログインのために発行されたアクセストークンは、上記情報の取得後に破棄し、保存しません。
		</p>

		<h3>外部サービスの資格情報</h3>
		<ul>
			<li>各サービスのアクセストークン・API キー・OAuth のトークン（{SOURCE_LABELS.join(' / ')}）</li>
			<li>接続先の識別情報（ワークスペース名、スペース名、インスタンス URL、対象ユーザー ID 等）</li>
		</ul>

		<h3>決済情報</h3>
		<ul>
			<li>Stripe の顧客 ID、サブスクリプション ID、契約状態、次回請求日</li>
		</ul>
		<p class="tiny muted">
			<strong>クレジットカード番号は当方では取得しません。</strong>決済は Stripe が処理し、
			カード情報は Stripe 上でのみ取り扱われます。
		</p>

		<h3>利用状況・設定</h3>
		<ul>
			<li>有料プランの対象月にアクセスしようとした記録（どの月を対象にしたか）</li>
			<li>稼働時間の推定に使うパラメータ（休憩とみなす無活動の長さ、対応時間バッファ、タイムゾーン）</li>
			<li>連携したいサービスの要望としてご入力いただいた内容（送信時に接続済みだったサービスの種別を含む）</li>
			<li>
				サービス改善のための利用状況（連携画面の表示、連携の開始・成功・失敗と、その対象サービスの種別）。
				入力されたトークンやエラーの内容は記録しません
			</li>
			<li>
				稼働表をプログラムから取得するための API キーを発行した場合、そのハッシュ値・先頭部分・
				発行日時・最終利用日時。キーそのもの（平文）は保存しません
			</li>
		</ul>
		<p class="tiny muted">
			推定パラメータは、次回以降の既定値として使うために保存します。あわせて、初期設定の値が
			妥当かどうかを検討するために統計として集計することがありますが、
			<strong>個人を識別できる形では利用せず、集計結果を自動で製品の初期値に反映することもしません。</strong>
		</p>
	</section>

	<section>
		<h2>2. 活動記録の取り扱い</h2>
		<p>
			稼働表の生成時に、登録された資格情報を用いて外部サービスの活動記録を取得します。取得するのは
			<strong>活動の時刻</strong>と、その日の作業内容を書くための<strong>見出し</strong>だけです。
		</p>
		<div class="panel scroll-x">
			<table>
				<thead>
					<tr><th>取得するもの</th><th>取得しないもの</th></tr>
				</thead>
				<tbody>
					<tr>
						<td>投稿・コミット・課題更新の<strong>時刻</strong></td>
						<td rowspan="2">
							<strong>メッセージの本文</strong><br />
							<strong>課題・チケットのコメント本文</strong><br />
							他の人の活動
						</td>
					</tr>
					<tr>
						<td>
							コミットメッセージの1行目 / 課題・チケットの件名 /<br />
							Merge Request・Pull Request のタイトル / Slack の<strong>チャンネル名</strong>
						</td>
					</tr>
				</tbody>
			</table>
		</div>
		<p class="tiny muted">
			見出しを取得するのは、稼働表の「作業内容」欄を書くための手がかりとして画面に並べるためです。
			稼働時間の計算には一切使いません。いずれも<strong>利用者ご自身が書いた作業の見出し</strong>であり、
			会話の内容は含みません。
		</p>
		<p>
			<strong
				>取得した活動記録および生成した稼働表を、当方のデータベースに保存することはありません。</strong
			>
			リクエストの処理中にメモリ上で集計し、結果を画面に返した時点で破棄します。
			稼働表を保存したい場合は、Excel / CSV / TSV をご自身でダウンロードしてください。
		</p>
		<p>
			ただし<strong>「生成した」という事実は記録します。</strong>記録するのは、生成した日時・対象の月・
			使用したサービス・取得できた活動の件数だけです。開始・終了・実働などの
			<strong>稼働表の内容は含みません。</strong>
			サービスが実際に使える結果を返せているかを把握し、改善の判断に使うためです。
		</p>
		<p>
			<strong>メッセージの本文は取得しません。</strong>
			稼働時間の推定に使うのは時刻の情報のみで、見出しは画面に表示するだけです。
		</p>
	</section>

	<section>
		<h2>3. 利用目的</h2>
		<ul>
			<li>本サービスの提供（アカウントの認証、稼働表の生成）</li>
			<li>有料プランの課金および請求</li>
			<li>お問い合わせへの対応</li>
			<li>不正利用の防止、および推定精度の改善の検討</li>
		</ul>
		<p class="tiny muted">
			利用者の活動記録を、当方の分析や機械学習モデルの学習のために利用することはありません。
		</p>
	</section>

	<section>
		<h2>4. 安全管理</h2>
		<ul>
			<li>
				外部サービスの資格情報は AES-256-GCM により暗号化して保存し、稼働表の生成時にのみ復号します。
				画面に再表示することはありません。
			</li>
			<li>通信は TLS により暗号化します。</li>
			<li>セッション情報は HttpOnly の Cookie で管理します。</li>
			<li>
				API キーは発行時に一度だけ表示し、ハッシュ化した値のみを保存します。キーでできるのは
				稼働表の取得だけで、いつでも無効化できます。
			</li>
		</ul>
	</section>

	<section>
		<h2>5. 第三者提供・外部委託</h2>
		<p>法令に基づく場合を除き、個人情報を第三者に提供することはありません。</p>
		<p>本サービスは、以下の外部サービスを利用しています。</p>
		<ul>
			<li><strong>GitHub / Google</strong> — ログイン認証</li>
			<li><strong>Stripe</strong> — 決済処理</li>
			<li>
				<strong>{SOURCE_LABELS.join(' / ')}</strong> — 利用者が接続した場合に限り、活動記録の取得
			</li>
			<li>
				<strong>Cloudflare</strong> — 配信と、アクセス状況の把握（下記）
			</li>
		</ul>
	</section>

	<section>
		<h2>6. Cookie とアクセス解析</h2>
		<p>
			ログイン状態の維持と、認証時の CSRF 対策のために Cookie を使用します。
			広告・行動追跡を目的とした Cookie は使用していません。
		</p>
		<p>
			どのページがどれだけ見られているかを把握するため、<strong>Cloudflare Web Analytics</strong>
			を利用しています。送信されるのは閲覧したページの URL・参照元・画面サイズなどで、
			<strong>Cookie も個人を識別する ID も使いません</strong>。
			稼働表の内容や活動記録が送信されることはありません。
		</p>
	</section>

	<section>
		<h2>7. 保有期間と削除</h2>
		<p>
			アカウント画面から、アカウントと保存されているすべての情報（資格情報・接続情報を含む）を
			いつでも削除できます。削除は取り消せません。
		</p>
		<p>
			決済に関する記録は、法令上の保存義務がある範囲で Stripe 側に保持されます。
		</p>
	</section>

	<section>
		<h2>8. 開示等の請求</h2>
		<p>
			保有個人データの開示、訂正、利用停止、削除のご請求は、下記の連絡先までお申し出ください。
			本人であることを確認のうえ、法令に従い対応します。
		</p>
	</section>

	<section>
		<h2>9. 改定</h2>
		<p>本ポリシーは変更することがあります。重要な変更を行う場合は、本サービス上で告知します。</p>
	</section>

	<section>
		<h2>お問い合わせ</h2>
		<p>{field(OPERATOR.name)}</p>
		<p>{field(OPERATOR.email)}</p>
	</section>
</article>
