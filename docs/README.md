# docs

| | |
| --- | --- |
| [self-hosting.md](self-hosting.md) | 自分で動かすときの外部サービスの設定と運用の注意 |
| [decisions/](decisions/) | **1決定1ファイル・追記のみ。** 却下した選択肢と理由を残す。書き換えない |
| [research/](research/) | 調査の生データ。引用元とともに置く |

決定記録は運営していたころ (2026年) に書いたもので、文中の「運営」「本番」「早期利用期間」は
ホスト版 (サービスは 2026 年に終了) のことを指す。

## 決定の一覧

欠番 (0004–0006・0010・0013・0014) は料金・集客など運営の事業判断で、公開版には含めていない。
コード中のコメントにこの番号が出てくることがある。

| | 決定 | 一行で |
| --- | --- | --- |
| [0001](decisions/0001-slack-distribution.md) | Slack は内部アプリ（BYO）一本 | Marketplace は `search:read` が拒否スコープで閉じている |
| [0002](decisions/0002-activity-sources.md) | 活動ソースは4つ。Calendar は採らない | 招待されただけの予定がノイズになる |
| [0003](decisions/0003-auth-github-only.md) | ログインは GitHub のみ・最小スコープ | ソース接続と分離。identities を users から分ける |
| [0007](decisions/0007-estimation-defaults.md) | 推定パラメータはユーザーごとに保存 | 集計はするが自動で既定値へ反映しない |
| [0008](decisions/0008-github-app.md) | GitHub ソースは PAT ではなく GitHub App | 権限を Contents/Metadata の読み取りだけに絞れる |
| [0009](decisions/0009-overtime-breakdown.md) | 残業は時間の内訳まで。割増率と金額は出さない | 推定値に率を掛けさせない |
| [0011](decisions/0011-google-drive-testing-mode.md) | Google ドライブ連携は未審査のまま出す | 制限付きスコープの審査は年次の有料監査 |
| [0012](decisions/0012-google-login.md) | ログインに Google を足し、GitHub より上に | 非エンジニアの受け皿 |
| [0015](decisions/0015-report-api.md) | 稼働表を機械から取る口は本人発行の API キー（Bearer） | Cookie 流用・署名 URL・PAT は却下、OIDC は保留 |
| [0016](decisions/0016-plane-source.md) | Plane を足す（自ホスト・Cloud とも） | 毎分60回の枠に収める。本文は頼まない |
| [0017](decisions/0017-plane-speed.md) | Plane の取得を速くする | 呼ぶ回数を枠に収め、経路の時間切れを延ばす |
| [0018](decisions/0018-api-complete-report.md) | API は欠けた CSV を返さない | 待ちきれなければ 503 と `Retry-After` |
