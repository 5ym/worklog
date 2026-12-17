# 調査: Slack の配布経路とスコープ

調査日: 2026-07-30 / 結論は [decisions/0001](../decisions/0001-slack-distribution.md)

`search.messages` を使うアプリを他人のワークスペースに届けられるか、という問いへの調査記録。
結論だけでなく引用と出典を残す。同じことを再調査しないため。

---

## 1. `search:read` は Marketplace の拒否スコープ（確定）

ガイドラインが名指ししている。

> "legacy/restricted scopes or methods, scopes that provide extensive access to workspace data
> without a clear use case that requires them, or coded workflow scopes
> (e.g. `admin.*`, `identity.*`, **`search:read`**, `workflow.steps:execute`, `triggers:*`)"

— [Slack Marketplace app guidelines and requirements](https://docs.slack.dev/slack-marketplace/slack-marketplace-app-guidelines-and-requirements/)

`*:history` による迂回も塞がれている。同ページが「してはいけないこと」として挙げている:

> "Request user token `*:history` and `files:read` scopes **for the collection of message and file data**"

また `search:read` 自体のリファレンスでも legacy 扱いになっている。

> "This is a legacy scope"（より granular な Real-time Search API 系スコープを推奨）

— [search:read scope](https://docs.slack.dev/reference/scopes/search.read/)

**ただし廃止はされていない。** user token で `search.all` / `search.files` / `search.messages` は動く。

---

## 2. ワークスペース側の設定（前提が逆だった）

**デフォルトは承認なしでインストールできる。**

> "By default, members can install apps without approval from a Workspace Owner."

— [Manage app approval for your workspace](https://slack.com/help/articles/222386767-Manage-app-approval-for-your-workspace)

設定は2種類あり、挙動が違う。

| 設定 | Marketplace 掲載版 | ユーザーが自作した内部アプリ |
| --- | --- | --- |
| 制限なし（**デフォルト**） | 通る | 通る |
| Marketplace のアプリのみ許可 | 通る | **通る** |
| 全アプリ承認必須 | 管理者承認待ち | 管理者承認待ち |

2行目について Slack が明言している。

> "Workspace Owners can set a permission to 'Only allow apps from the Slack Marketplace' ...
> **This will not prevent members from creating and installing internal apps.**"

— [Add apps to your Slack workspace](https://slack.com/help/articles/202035138-Add-apps-to-your-Slack-workspace)

**重要:** 内部アプリが Marketplace 版より有利になる設定は存在しない（3行目は両方詰む）。
つまり内部アプリ方式は「WS 設定への fallback」ではなく、Marketplace が使えないことへの唯一の答え。

App approval の管理機能自体は Enterprise 限定。

> "The features within are only available to Slack workspaces on an Enterprise plan."

— [Managing app approvals](https://docs.slack.dev/admins/managing-app-approvals/)

---

## 3. 代替: Real-time Search API（2026-02 発表）

Slack が `search:read` の代替として案内しているのが `assistant.search.context` と
granular な `search:read.public` / `.private` / `.im` / `.mpim` / `.users` / `.files`。

— [Announcing the Slack MCP server and Real-time Search API](https://docs.slack.dev/changelog/2026/02/17/slack-mcp/)
— [assistant.search.context method](https://docs.slack.dev/reference/methods/assistant.search.context/)

**worklog には使えない。** 条件が4つ刺さる。

| 条件 | 引用 / 内容 | worklog への影響 |
| --- | --- | --- |
| データ保存の禁止 | "You must not store or copy any of the data retrieved from this API. You may not use any of this data for training." | 稼働表を生成・保存する製品と両立しない |
| ゲスト利用不可 | "Workspace guests are not permitted to access apps using platform AI features" | **常駐・業務委託は客先 WS でゲストのことが多い＝ターゲット直撃** |
| プラン制限 | semantic search は Business+ / Enterprise+（Slack AI Search を含むプラン） | 客先のプランに依存する |
| AI features 限定 | "exclusively in your app using AI features" | worklog は AI エージェントではない。申請の筋が悪い |

— [Using the Real-time Search API](https://docs.slack.dev/apis/web-api/real-time-search-api/)

その他: 結果は1リクエスト最大20件、user あたり 10 req/min。
`from:` に相当する作成者フィルタがドキュメントに見当たらない（未確認・深追いしていない）。

利用可能なアプリの種別は限定されている。

> "Available for directory-published apps and internal apps only"

---

## 4. レート制限（2025-05 の変更）— 内部アプリは対象外

`conversations.history` 経路を検討する際の決定的な材料。

> "The `conversations.history` API method rate limit for commercially distributed apps created
> after May 29, 2025 ... will be limited to 1 request per minute, unless they are approved for
> the Slack Marketplace. These methods will have a new rate limit of 15 messages per request."

> "**Internal customer-built apps will not notice any changes.**"

— [Rate limit changes for non-Marketplace apps](https://docs.slack.dev/changelog/2025/05/29/rate-limit-changes-for-non-marketplace-apps/)
— [Clarifying rate limit changes](https://docs.slack.dev/changelog/2025/06/03/rate-limits-clarity/)

つまり:

- **非掲載の配布アプリ**で `conversations.history` を使う経路は実質死んでいる（15件/req・1req/分）
- **内部アプリ**は制限強化の対象外。これが内部アプリ方式を選ぶ強い理由のひとつ

---

## 5. App Manifest を URL で渡せる

内部アプリ方式のオンボーディングを短縮する手段。

```
https://api.slack.com/apps?new_app=1&manifest_yaml=<URL エンコードした manifest>
```

— [Configuring apps with app manifests](https://docs.slack.dev/app-manifests/configuring-apps-with-app-manifests/)
— [Manifesting your app](https://slack.dev/manifesting-your-app/)

これでユーザー側は「リンクを踏む → Create → Install to Workspace → Allow → `xoxp-` をコピー」
の4クリック＋1貼り付けまで縮まる。要求スコープが `search:read` ひとつだけなので同意画面も軽い。

実装は [`src/lib/slack-manifest.ts`](../../src/lib/slack-manifest.ts)。

---

## 未確認のまま残したこと

Real-time Search API 経路は保存禁止とゲスト除外でほぼ死んでいるため深追いしていない。
もし覆したくなったら以下を確認する。

- キーワードモード（`disable_semantic_search`）が Pro プランで動くか
- `creator` / `with` modifier で作成者を絞れるか

両方 YES なら再検討の余地がある。
