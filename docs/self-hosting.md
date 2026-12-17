# 自分で動かす

起動のしかたと環境変数は [README](../README.md#自分で動かす)。ここは外部サービスの登録と運用の注意。
以下の `<公開URL>` は自分で立てたときの URL（例: `https://worklog.example.com`）。

## 外部サービスを設定する

どれも任意。設定したものだけが画面に出る（未設定のものは「未設定」「準備中」と出るだけで、他には影響しない）。
ログインには GitHub か Google のどちらかが要る。

| | |
| --- | --- |
| GitHub OAuth App | ログイン用。callback は `<公開URL>/auth/github/callback`。スコープは `read:user` `user:email` だけ |
| Google ログイン | ログイン用。**ドライブ連携とは別の Cloud プロジェクトで作る**（下記） |
| GitHub App | 稼働ソース用。OAuth App とは**別に作る**（下記） |
| Jira OAuth | 稼働ソース用（下記）。未設定でも API トークン方式は使える |
| Slack OAuth | 稼働ソース用（下記）。未設定でも手動トークン方式は使える |
| Google OAuth | 稼働ソース用（ドライブ連携。下記） |
| Stripe | 課金するときだけ。Price を `STRIPE_PRICE_ID` へ。webhook は `<公開URL>/billing/webhook` に `checkout.session.completed` と `customer.subscription.created` / `updated` / `deleted`。`automatic_tax` と Customer Portal を使っているので両方を有効にする |

Backlog・Redmine・OpenProject・Plane は利用者が画面で API キーを入れる方式で、運営側の登録は要らない。

### GitHub App（稼働ソースの GitHub 連携）

<https://github.com/settings/apps> → **New GitHub App**。

| 項目 | 値 |
| --- | --- |
| Homepage URL | `<公開URL>` |
| Callback URL / Setup URL | `<公開URL>/connect/github/callback` |
| Redirect on update | **ON**（対象リポジトリを変えたときも戻ってこられるように） |
| Webhook → Active | **OFF**（使わない） |
| Repository permissions | **Contents: Read-only** と **Metadata: Read-only** だけ |
| Where can this be installed | **Any account**（利用者の org にも入れられるように） |

作成後に **Generate a private key** で `.pem` を落とし、`GITHUB_APP_ID`（設定ページ上部の数字）・
`GITHUB_APP_SLUG`（`https://github.com/apps/<ここ>`）・`GITHUB_APP_PRIVATE_KEY`（`.pem` の中身。`\n` で1行にしてもよい）に入れる。
自分以外にも使わせるなら **Make this GitHub App public** を押す。

### Jira OAuth 2.0 (3LO)

<https://developer.atlassian.com/console/myapps/> → **Create** → **OAuth 2.0 integration**。

| 項目 | 値 |
| --- | --- |
| Access type | **Resource-level** |
| Permissions | **Jira API** を追加し、`read:jira-work` と `read:jira-user` |
| Callback URL | `<公開URL>/connect/jira/callback` |
| Distribution | **Sharing を有効にする**（他の人が認可できるように。審査は不要） |

**Account-level にしない。** 1つのリフレッシュトークンで全サイトを見る形になり、サイトごとに接続を作ると
片方の更新でもう片方のトークンが無効になる。値は `JIRA_CLIENT_ID` / `JIRA_CLIENT_SECRET`。
Data Center / Server には 3LO が無いので、そちらは API トークン方式で繋ぐ。

### Slack OAuth（任意）

1. <https://api.slack.com/apps> でアプリを作る
2. **OAuth & Permissions → User Token Scopes** に `search:read`（Bot Token Scopes には何も足さない）
3. **Redirect URLs** に `<公開URL>/connect/slack/callback`
4. 自分のワークスペース以外でも使うなら **Manage Distribution → Activate Public Distribution**
5. Client ID / Secret を `SLACK_CLIENT_ID` / `SLACK_CLIENT_SECRET` に

token rotation は **Opt In しない**（トークンが短時間で失効し、繋ぎ直しになる）。

### Google（ドライブ連携）

ドライブ系は制限付きスコープで、審査済みにするには年次の有料監査（CASA）が要る
（[0011](decisions/0011-google-drive-testing-mode.md)）。未審査のまま公開ステータスを**本番**にして使う
（テストのままだとリフレッシュトークンが7日で失効する）。

1. **Google Drive API** と **Drive Activity API** を有効にする
2. OAuth 同意画面: External・公開ステータスは本番・スコープは `drive.metadata.readonly` / `drive.activity.readonly` / `openid` / `email`。
   「検証センター」から審査は送らない
3. OAuth クライアント ID（ウェブ アプリケーション）。リダイレクト URI は `<公開URL>/connect/google/callback`
4. 値は `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`

未審査なので認可の途中で「このアプリは Google で確認されていません」が出る。
**同意した人数が通算100人に達すると新規の認可が止まる**（リセットできない）。

### Google ログイン（ドライブ連携とは別プロジェクト）

同じプロジェクトを使い回すと、ドライブ側が止められたときにログインまで巻き添えになる（[0012](decisions/0012-google-login.md)）。
新しいプロジェクトで、スコープは `openid` / `userinfo.email` / `userinfo.profile` だけ、
リダイレクト URI は `<公開URL>/auth/google/callback`。値は `GOOGLE_LOGIN_CLIENT_ID` / `GOOGLE_LOGIN_SECRET`。

## 運用の注意

- **`ENCRYPTION_KEY` を後から変えない。** 利用者の資格情報を暗号化している鍵で、変えると既存の全接続が復号できなくなる
- **1プロセスで動かす。** DB は SQLite の単一ファイル（WAL）。レプリカを増やすと壊れる
- **公開 URL は Host ヘッダと既定のスキーム `https` から決まる。** adapter-bun に実行時の `ORIGIN` は無い。
  前段が Host を書き換える・平文の http で公開すると、フォーム送信がすべて 403
  （`Cross-site POST form submissions are forbidden`）になる。そのときは `HOST_HEADER` / `PROTOCOL_HEADER`
  （`x-forwarded-host` / `x-forwarded-proto`）を渡す
- **マイグレーションは起動後の最初の `/healthz` で走る。** 終わるまで `/healthz` は 503。
  2つ同時に起動しても `BEGIN IMMEDIATE` で順に適用される。列を消す・作り直すような変更の版に上げるときは、
  古いプロセスを止めてから新しいものを起動する
- **生成は同期処理で十数秒かかることがある。** 前段のタイムアウトは120秒程度に延ばす（Plane を待つ CSV の API は最大75秒待つ）
- 取得の上限は Slack 50ページ / GitHub 100リポジトリ / Jira 200課題

## プラン制限と管理

運営していたころの Free / Pro（[`src/lib/pricing.ts`](../src/lib/pricing.ts)）がコードに残っている。
**`ENFORCE_PLAN_LIMITS` は未設定だと制限が効く。** 課金せずに使うなら `ENFORCE_PLAN_LIMITS=false` にする。
全員の制限が外れる（画面には運営時の「早期利用期間・全機能開放中」の案内が出る）。

個別に Pro にするなら運用スクリプトで DB を書き換える（Stripe とは同期しない）。

```sh
docker compose exec worklog bun scripts/set-plan.ts                    # 一覧
docker compose exec worklog bun scripts/set-plan.ts me@example.com pro  # 変更
```

`ADMIN_GITHUB_LOGINS`（GitHub の login かメールアドレスをカンマ区切り）に入れた人は `/admin` を開ける。

## 通知（Mattermost）

`MATTERMOST_WEBHOOK_URL` に incoming webhook の URL を入れると、サーバーエラー・ソースの取得失敗・
決済の同期失敗・新規登録・連携の要望・遅い生成・到達率のダイジェスト（`DIGEST_HOUR` / `DIGEST_TZ`、既定 9時 JST）を送る。
送る前に資格情報とメールアドレスは伏せる。同じエラーは10分に1回まで。未設定なら何も送らない。
