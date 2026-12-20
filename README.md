# worklog

**API のログから、先月の稼働表を今から作るツール。**

Slack / GitHub / GitLab / Backlog / Jira / OpenProject / Redmine / Plane / Google ドライブの API ログを横断し、
日別の稼働開始・終了・休憩・実働を推定する。常駐エージェントを入れる必要がなく、過去の月にも遡って生成できる。
日報の下書きと、稼働表の CSV / TSV も出せる。

> [!NOTE]
> ホスト版のサービスは 2026 年に終了した。このリポジトリはそのコードを公開したもので、
> 使うには自分で動かす（[自分で動かす](#自分で動かす)）。ライセンスは [AGPL-3.0](LICENSE)。

## 構成

| ディレクトリ | 役割 |
| --- | --- |
| [`dotnet/src/Worklog/Slices/`](dotnet/src/Worklog/Slices/) | 画面（ログイン → 連携設定 → 月選択 → 稼働表・日報）。RazorSlices |
| [`dotnet/src/Worklog/Logic/`](dotnet/src/Worklog/Logic/) | 集計ロジックとプラン判定ルール。純粋関数のみで、**テストはここに集中している** |
| [`dotnet/src/Worklog/Sources/`](dotnet/src/Worklog/Sources/) | 取得ソース別クライアント |
| [`dotnet/src/Worklog/Server/`](dotnet/src/Worklog/Server/) | 認証・SQLite・トークン暗号化・プラン判定 |
| [`dotnet/src/Worklog/Slices/Legal.cs`](dotnet/src/Worklog/Slices/Legal.cs) | 運営者の情報（利用規約・プライバシーポリシーの雛形に出る）。人に使わせるなら埋める |
| [`dotnet/src/Worklog/client/`](dotnet/src/Worklog/client/) | 画面の TS と CSS。Bun で検査・圧縮してから実行ファイルに埋め込む |
| [`e2e/`](e2e/) | E2E（TS。スタブのサーバ越しに実行ファイルを叩く） |
| [`docs/`](docs/) | 自分で動かすときの設定・決定記録・調査（[索引](docs/README.md)） |

ASP.NET Core（Minimal API + [RazorSlices](https://github.com/DamianEdwards/RazorSlices)、Native AOT）+ SQLite + [Blades の Pico](https://blades.dev/css/pico/)（Pico CSS を引き継いだもの）。
`src/` は移す前の SvelteKit 版で、もう配っていない（消す予定）。

見た目は `client/app.css` 一枚（素の CSS。Pico を `@layer` に入れて読み、当たって困る部品だけ打ち消す）。
画面ごとの調整は `.p-<画面>` の下に閉じる。

**イメージは 1 つの実行ファイル（AOT）と chiseled の土台だけ。** シェルも .NET の実行環境も入っていない。

## 自分で動かす

イメージは `ghcr.io/5ym/worklog` に置いてある（main の最新は `latest` とコミットの sha。`v1.2.3` を打つと `1.2.3` と `1.2`。linux/amd64 と linux/arm64）。

```sh
docker run -d --name worklog -p 3000:3000 \
  -v worklog-data:/usr/src/app/data \
  -e ENCRYPTION_KEY="$(openssl rand -base64 32)" \
  -e GITHUB_CLIENT_ID=... -e GITHUB_CLIENT_SECRET=... \
  ghcr.io/5ym/worklog
```

自分でビルドするなら `docker build -t worklog .`。

`ENCRYPTION_KEY` は一度決めたら変えない（変えると保存済みの資格情報が全部読めなくなる）。
前段に HTTPS のリバースプロキシを置き、Host ヘッダをそのまま渡す。死活は `/healthz`。
データは `/usr/src/app/data/worklog.db`（SQLite）だけなので、このボリュームをバックアップする。

### 環境変数

ほとんどは任意で、設定したものだけが画面に出る。外部サービスの登録手順は **[docs/self-hosting.md](docs/self-hosting.md)**。
雛形とコメントは [`compose.override.yml.example`](compose.override.yml.example)。

| 変数 | |
| --- | --- |
| `ENCRYPTION_KEY` | **必須。** 資格情報を暗号化する鍵（`openssl rand -base64 32`） |
| `ENFORCE_PLAN_LIMITS` | 既定は制限なし（全員が全期間・全ソース）。`true` で Free を「今月と先月・連携1つまで」にする（[docs](docs/self-hosting.md#プラン制限と管理)） |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | ログイン（GitHub OAuth App） |
| `GOOGLE_LOGIN_CLIENT_ID` / `GOOGLE_LOGIN_SECRET` | ログイン（Google） |
| `GITHUB_APP_ID` / `GITHUB_APP_SLUG` / `GITHUB_APP_PRIVATE_KEY` | 稼働ソースの GitHub（GitHub App） |
| `SLACK_CLIENT_ID` / `SLACK_CLIENT_SECRET` | 稼働ソースの Slack を OAuth で繋ぐ（無くても手動トークンで繋げる） |
| `JIRA_CLIENT_ID` / `JIRA_CLIENT_SECRET` | 稼働ソースの Jira Cloud を OAuth で繋ぐ（無くても API トークンで繋げる） |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | 稼働ソースの Google ドライブ |
| `ADMIN_GITHUB_LOGINS` | `/admin` を開ける人（GitHub の login かメールアドレス、カンマ区切り） |
| `MATTERMOST_WEBHOOK_URL` | エラー・登録などの通知先（任意） |
| `DATABASE_PATH` | 既定 `./data/worklog.db`（イメージでは `/usr/src/app/data/worklog.db`） |
| `HOST_HEADER` / `PROTOCOL_HEADER` | 前段が Host を書き換える・平文で受けるとき（`x-forwarded-host` など） |

Backlog・Redmine・OpenProject・Plane・GitLab は、利用者が画面で API キーやトークンを入れて繋ぐ。

利用規約・プライバシーポリシー（`dotnet/src/Worklog/Slices/Pages/Terms.cshtml`・`Privacy.cshtml`）は雛形で、画面にもそう出る。
人に使わせるなら [`Legal.cs`](dotnet/src/Worklog/Slices/Legal.cs) と合わせて自分の運用に合わせて書き換える。
課金の仕組みは持っていない（ホスト版の Stripe 連携は外した）。

## 開発環境

**手元に .NET も Bun も入れない。** すべてコンテナ内で実行する。

```sh
./s.sh u     # 起動 (初回は compose.override.yml を作るので、値を埋めてからもう一度)
./s.sh t     # ユニットテスト (MSTest)
./s.sh e     # E2E テスト
./s.sh c     # 検査 (画面の TS・CSS の bun lint / fmt / check と、C# の dotnet format)
./s.sh p     # プランの確認・変更
```

`compose.override.yml`（gitignore 済み）は `compose.override.yml.example` から作る。
compose は E2E 用に組むので `http://localhost:3000` で動く。GitHub OAuth App の callback は `http://localhost:3000/auth/github/callback`。

テストは E2E が主軸（[e2e/](e2e/)）。各ソースを
スタブサーバーに向けて、実行ファイル越しに通す。**外部サービスへの通信は一切発生しない**ので
CI でそのまま回る（`SLACK_API_BASE` 等の上書きと、E2E 用のビルドでしか開かない `/auth/e2e`）。

ユニットテスト（`dotnet/tests/`）は集計ロジックの純粋関数を中心に、**E2E から到達できない境界**
（うるう年、TZ・DST、プランの日付境界、入力の正規化）を受け持つ。

## 稼働の推定モデル

活動のない空白は稼働ではない、という前提を置く。

- 各イベントに「その前後どれくらい働いていたか」のバッファを与える。**バッファはソース別・非対称**
  （[`SourceBuffer`](dotnet/src/Worklog/Logic/Summarize.cs)）。コミットは作業の区切りに打つものなので手前に長く取り、
  チャットの投稿は前後対称にする
- バッファ込みで既定 45分以上空いたら休憩として区切る（労基法34条の最低休憩が45分で、そこに
  合わせている職場が多いため。60分だと45分の昼休みを検出できず実働に混ざる）
- **稼働日は 5:00 始まり**。深夜まで働いた日が2日に割れないようにし、24時を超えた時刻は 25:30 のように表示する
- 稼働開始 = 最初のセッション開始、稼働終了 = 最後のセッション終了、実働 = 終了 − 開始 − 休憩

閾値は稼働表の画面から変更して再計算できる。既定値の妥当性は本人しか判定できないため、必ず触れる場所に置いている。

## API（稼働表の CSV を機械から取る）

```sh
curl -H "Authorization: Bearer wl_…" <公開URL>/api/reports/2026-09.csv
```

- キーはアカウント画面で本人が発行する（一度だけ表示・DB にはハッシュのみ・1ユーザー1本・いつでも無効化）
- 返るのは画面の「CSV をダウンロード」と同じもの。保存した既定値・クエリでの上書き・プランの判定も画面と同じ
- **できるのは取得だけ。** Cookie は見ないので、キーが漏れても連携やアカウントは触れない
- 401 キー無し／不正、400 月の形式・未来の月、402 プラン対象外、409 連携なし、502 どれかのソースの取得に失敗、503 取得が待ちきれなかった（`Retry-After` の秒数おいて取り直す）。失敗は JSON の `{ error }`
- **欠けた CSV は返さない。** 画面は Plane を12秒で打ち切って途中でも出すが、API は最大75秒待ち、それでも途中なら 503（[0018](docs/decisions/0018-api-complete-report.md)）

経緯と却下した選択肢は [docs/decisions/0015-report-api.md](docs/decisions/0015-report-api.md)。

## 認証と連携

- **ログインは GitHub か Google。** GitHub のスコープは `read:user` と `user:email` だけで、リポジトリは読まない。
  取得したアクセストークンは保存せず、その場で破棄する。
  `users` と `identities` を分離してあるので、同じユーザーに複数のログイン方法を足せる。
- **稼働ソースはユーザーが自分で資格情報を登録する。** Slack はユーザー自身が内部アプリを作って
  ユーザートークン（`xoxp-`）を貼る。App Manifest を URL に載せて渡すので、リンクを踏んで
  Create → Install → Allow → コピー の数手で終わる。
- 資格情報はすべて AES-256-GCM で暗号化して保存し、稼働表の生成時にのみ復号する。画面に再表示しない。

Slack が内部アプリ方式である理由は、`search:read` が Slack Marketplace のガイドラインで拒否スコープに
名指しされているため。詳細は [docs/decisions/0001-slack-distribution.md](docs/decisions/0001-slack-distribution.md) と
[docs/research/slack-marketplace.md](docs/research/slack-marketplace.md)（引用と出典）を参照。

## 設計上の制約

> データの所有者はエンジニア本人。チーム機能は必ず本人のオプトインを経由し、
> 管理者に見せるのは「本人が提出した稼働表」であって、生の活動ログではない。

「管理者が全員の生データを見られる」を一度でも作ると、製品が監視ツールに変質する。

この方針は実装にも表れている。**活動ログと稼働表は保存しない。**
リクエスト中にメモリ上で集計し、画面に返した時点で破棄する。
「推定値の下書き」であって記録ではないというポジションを、実装で崩せないようにするため。

## ライセンス

[AGPL-3.0](LICENSE)
