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
| [`src/routes/`](src/routes/) | 画面（ログイン → 連携設定 → 月選択 → 稼働表・日報） |
| [`src/lib/worklog/`](src/lib/worklog/) | 集計ロジックとプラン判定ルール。純粋関数のみで、**テストはここに集中している** |
| [`src/lib/server/sources/`](src/lib/server/sources/) | 取得ソース別クライアント（一覧は [`src/lib/sources.ts`](src/lib/sources.ts)） |
| [`src/lib/server/`](src/lib/server/) | 認証・SQLite・トークン暗号化・プラン判定 |
| [`src/lib/legal.ts`](src/lib/legal.ts) | 運営者の情報（利用規約・プライバシーポリシーの雛形に出る）。人に使わせるなら埋める |
| [`docs/`](docs/) | 自分で動かすときの設定・決定記録・調査（[索引](docs/README.md)） |

SvelteKit + SQLite（`bun:sqlite`）+ [Blades の Pico](https://blades.dev/css/pico/)（Pico CSS を引き継いだもの）。

見た目は [`src/app.css`](src/app.css) 一枚（素の CSS。Pico を `@layer` に入れて読み、当たって困る部品だけ打ち消す）に
共通クラスを置き、画面ごとの調整は各 `.svelte` の `<style>` に閉じる。

**ランタイムは bun。** `bun:sqlite` を使っているため node では起動しない。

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
| `HOST_HEADER` / `PROTOCOL_HEADER` / `ADDRESS_HEADER` | 前段が Host を書き換える・平文で受けるとき（`x-forwarded-host` など） |

Backlog・Redmine・OpenProject・Plane・GitLab は、利用者が画面で API キーやトークンを入れて繋ぐ。

利用規約・プライバシーポリシー（`src/routes/terms`・`src/routes/privacy`）は雛形で、画面にもそう出る。
人に使わせるなら [`src/lib/legal.ts`](src/lib/legal.ts) と合わせて自分の運用に合わせて書き換える。
課金の仕組みは持っていない（ホスト版の Stripe 連携は外した）。

## 開発環境

**ローカルの bun / node は使わない。** バージョン差で事故るので、すべてコンテナ内で実行する。
`bun install` をリポジトリ直下で実行すると `preinstall` が止める。

```sh
./s.sh i     # 初回: compose.override.yml 作成 → コンテナ内で bun i → 起動
./s.sh u     # 起動
./s.sh t     # ユニットテスト
./s.sh e     # E2E テスト
./s.sh c     # 型チェック
./s.sh b     # コンテナ内のシェル
```

`./s.sh i` が `compose.override.yml.example` から `compose.override.yml`（gitignore 済み）を作る。値を埋めてから起動する。
`http://localhost:3000` で開く。GitHub OAuth App の callback は `http://localhost:3000/auth/github/callback`。

型チェックは TypeScript 7（ネイティブ版、`@typescript/native`）の tsc で回す（`scripts/typecheck.ts`）。
`svelte-kit sync` と `vite build` は TS 7 だけだと Bun の不具合（oven-sh/bun#39747）で落ちるので、`typescript`（6）も残す。
`.svelte` は `@sveltejs/ts-content-mapper`（tsconfig の `contentMappers`）で読ませる。これは本物の Node で
動くので、開発用のコンテナ（Dockerfile の `base` 段）と CI には Node を入れてある。

テストは E2E が主軸（[e2e/](e2e/)）。各ソースを
スタブサーバーに向けて、実サーバー越しに通す。**外部サービスへの通信は一切発生しない**ので
CI でそのまま回る（`SLACK_API_BASE` 等の上書きと、dev ビルドでしか開かない `/auth/e2e`）。

ユニットテストは `src/lib/worklog/` の純粋関数だけに絞り、**E2E から到達できない境界**
（うるう年、TZ・DST、プランの日付境界、入力の正規化）を受け持つ。

## 稼働の推定モデル

活動のない空白は稼働ではない、という前提を置く。

- 各イベントに「その前後どれくらい働いていたか」のバッファを与える。**バッファはソース別・非対称**
  （[`SOURCE_BUFFER`](src/lib/worklog/summarize.ts)）。コミットは作業の区切りに打つものなので手前に長く取り、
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
