# 0001. Slack の配布経路は内部アプリ（BYO）一本にする

- 日付: 2026-07-30
- 状態: 採用（**2026-09-02 に OAuth 配布を併設** — 下記追記）
- 関連: [research/slack-marketplace.md](../research/slack-marketplace.md)

## 決めたこと

**ユーザー自身が自分のワークスペースに内部アプリを作り、発行された `xoxp-` を worklog に貼る。**

Slack Marketplace への掲載は狙わない。App Manifest を URL に載せて渡すことで、ユーザー側の手数を
「リンクを踏む → Create → Install to Workspace → Allow → トークンをコピー」まで縮める。

## なぜ

当初は Marketplace 掲載を前提に進めようとしたが、**調査の結果その道は閉じていた。**

Slack Marketplace のガイドラインが `search:read` を拒否スコープとして名指ししている。

> "legacy/restricted scopes or methods ... (e.g. `admin.*`, `identity.*`, **`search:read`**, `workflow.steps:execute`, `triggers:*`)"

user token の `*:history` も「メッセージデータ収集目的での要求」が NG 行為として明記されており、迂回もできない。

内部アプリを選ぶ利点:

- `search:read` は legacy 表記だが**内部アプリでは現役**。DM を含む本人の全投稿が取れる = 精度が最大
- **2025年5月のレート制限強化の対象外**（"Internal customer-built apps will not notice any changes"）。
  非掲載の配布アプリは `conversations.history` が 15件/req・1req/分 に絞られており、そちらは実質死んでいる
- 審査ゼロ = Slack の審査期間・ポリシー変更から独立して出荷できる
- 「Marketplace のアプリのみ許可」設定の WS でも通る（内部アプリは妨げないと Slack が明言）。
  詰むのは「全アプリ承認必須」だけ

ターゲットがエンジニア層なので、アプリ作成とトークン貼り付けの摩擦は払える。

### 途中で分かった前提の誤り

当初「一般メンバーはワークスペースの初期設定でアプリを入れられない」と想定していたが**逆**だった。
**WS のデフォルトは承認なしでインストールできる。** 承認必須は管理者が明示的に ON にする設定。
（Enterprise Grid の常駐先はほぼ確実に締まっている、という読みは変わらない）

## 却下した選択肢

| 選択肢 | 却下の理由 |
| --- | --- |
| **Marketplace 掲載** | `search:read` が拒否スコープとして名指しされている。確定で不可 |
| **bot token + `conversations.history`**（本人が bot をチャンネルに招待） | Marketplace 審査を通せる唯一の筋で、遡及も効いた。だが DM が取れず、招待漏れチャンネルも落ちる。内部アプリを選ぶなら妥協する理由がない |
| **Real-time Search API / `assistant.search.context`**（2026-02 発表、granular な `search:read.*`） | Slack 公式の代替だが、**取得データの保存が禁止**（"You must not store or copy any of the data retrieved from this API"）、**ゲストは利用不可**、semantic search は Business+ / Enterprise+ 限定、AI features を持つアプリ限定。稼働表を出す製品と両立しない |
| **Events API** | 遡及不可。「先月分を今から」という売り物そのものが死ぬ |
| **Discovery API** | Enterprise Grid + partner program 限定。個人向けには論外 |

## 副作用として受け入れたこと

- **非エンジニア層には構造的に売れない。** 到達できるのは「自分の WS にアプリを作れる立場の人」だけ。
  ターゲット（請求するエンジニア）とほぼ重なるので許容する
- **ユーザーのトークンをサーバーで預かる形になる。** 暗号化保存で緩和するが、根本的な回答は
  0005（非公開の事業判断。公開版には含めない） の source-available 化

## 後で見直す条件

- Slack が `search:read` を実際に廃止した → 事業の kill switch。「Slack 抜きで成立するか」の実測が保険
- Slack が Marketplace のポリシーを変え、`search:read` 相当が承認されるようになった
- Real-time Search API の保存禁止条項が緩和され、かつゲストが使えるようになった


## 追記（2026-09-02）: Marketplace 非掲載の OAuth 配布を併設する

BYO 一本の前提は「ターゲットがエンジニア層なので摩擦を払える」だったが、
検索広告で**非エンジニアの流入を買い始めた**ことで崩れた（「稼働表 テンプレート」等で
来る人にアプリ作成とトークン貼り付けは要求できない）。

Slack アプリの **Public Distribution は Marketplace 掲載と独立**しており、審査なしで
どのワークスペースの人でも OAuth からインストールできる。`search:read` の拒否スコープ指定は
Marketplace 審査の話なので、審査を受けない非掲載アプリには適用されない。
2025年5月のレート制限強化も対象は `conversations.*` で、`search.messages` は対象外。

- 連携画面に「Slack に接続する」（OAuth・2クリック）を出し、**BYO の手動手順も残す**。
  配布アプリは「承認必須」「Marketplace のアプリのみ許可」のワークスペースで詰まり、
  内部アプリはそこを通れる — 両方あって初めて全員に経路がある
- トークンの検証・保存は手動貼り付けと同じ `connectSlack` を通す（経路が2つでも接続の形は1つ）
- リスク: Slack が非掲載アプリの `search:read` を将来締める可能性はある。
  そのときは OAuth ボタンを消すだけで BYO に戻れる（Google ドライブの未審査運用 0011 と同じ割り切り）
