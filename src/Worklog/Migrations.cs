namespace Worklog.Data;

/// <summary>
/// スキーマ (旧 TS 版の lib/server/migrations.ts の MIGRATIONS をそのまま写したもの)。PRAGMA user_version を見る前進だけの仕組み。
/// 末尾に足していく。既存の要素は書き換えない (適用済みの DB に反映されない)
/// </summary>
internal static class Migrations
{
    public static readonly string[] All =
    [
        // --- 1: 初期スキーマ ---
        """
        CREATE TABLE users (
          id          TEXT PRIMARY KEY,
          created_at  INTEGER NOT NULL
        );

        -- 認証プロバイダを users から切り離しておく。
        -- フェーズ1は GitHub のみだが、フェーズ2で管理者向けにメールリンクを足す前提。
        CREATE TABLE identities (
          id               TEXT PRIMARY KEY,
          user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          provider         TEXT NOT NULL,
          provider_user_id TEXT NOT NULL,
          email            TEXT,
          display_name     TEXT,
          avatar_url       TEXT,
          created_at       INTEGER NOT NULL,
          UNIQUE (provider, provider_user_id)
        );
        CREATE INDEX idx_identities_user ON identities(user_id);

        CREATE TABLE sessions (
          id          TEXT PRIMARY KEY,
          user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          expires_at  INTEGER NOT NULL,
          created_at  INTEGER NOT NULL
        );
        CREATE INDEX idx_sessions_user ON sessions(user_id);

        -- 稼働ソースの資格情報。secret は必ず暗号化して入れる(crypto.ts)。
        CREATE TABLE source_credentials (
          id          TEXT PRIMARY KEY,
          user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          kind        TEXT NOT NULL,
          secret      TEXT NOT NULL,
          meta        TEXT NOT NULL DEFAULT '{}',
          created_at  INTEGER NOT NULL,
          updated_at  INTEGER NOT NULL,
          UNIQUE (user_id, kind)
        );
        """,
        // --- 2: プランと Stripe サブスクリプション ---
        """
        -- plan は「解決済みの権限」。Stripe の webhook が subscription_status から更新する。
        -- 判定のたびに Stripe を叩かないため、ここを読むだけで済むようにしている。
        ALTER TABLE users ADD COLUMN plan TEXT NOT NULL DEFAULT 'free';
        ALTER TABLE users ADD COLUMN plan_updated_at INTEGER;
        ALTER TABLE users ADD COLUMN stripe_customer_id TEXT;
        ALTER TABLE users ADD COLUMN stripe_subscription_id TEXT;
        ALTER TABLE users ADD COLUMN subscription_status TEXT;
        ALTER TABLE users ADD COLUMN current_period_end INTEGER;
        ALTER TABLE users ADD COLUMN cancel_at_period_end INTEGER NOT NULL DEFAULT 0;
        CREATE INDEX idx_users_stripe_customer ON users(stripe_customer_id);

        -- paywall に当たった記録。「どれだけ遡りたいか」はフェーズ1で一番知りたい需要データ。
        CREATE TABLE paywall_hits (
          id               TEXT PRIMARY KEY,
          user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          requested_month  TEXT NOT NULL,
          created_at       INTEGER NOT NULL
        );
        CREATE INDEX idx_paywall_hits_user ON paywall_hits(user_id);

        -- Stripe は webhook を再送するので、処理済みイベントを記録して冪等にする。
        CREATE TABLE processed_webhooks (
          id          TEXT PRIMARY KEY,
          type        TEXT NOT NULL,
          created_at  INTEGER NOT NULL
        );
        """,
        // --- 3: 早期利用期間の計測 ---
        """
        -- 早期利用期間は制限を適用しないが「壁を立てていたら当たっていた」記録は残す。
        -- 実際にブロックした(1)のか、記録だけ(0)なのかを区別できるようにする。
        ALTER TABLE paywall_hits ADD COLUMN enforced INTEGER NOT NULL DEFAULT 1;
        """,
        // --- 4: 推定パラメータの既定値をユーザーごとに保存する ---
        """
        -- 月1回のジョブなので、毎回打ち直させない。
        -- 集計して既定値の妥当性を見るのにも使うが、自動でグローバルな既定値へは反映しない
        -- (docs/decisions/0007 参照)。
        CREATE TABLE user_settings (
          user_id         TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          break_minutes   INTEGER NOT NULL,
          per_msg_minutes INTEGER NOT NULL,
          tz              TEXT NOT NULL,
          updated_at      INTEGER NOT NULL
        );
        """,
        // --- 5: 連携ソースの要望 ---
        """
        -- 「繋ぎたいサービスが無い」と気づいた瞬間に書いてもらう。
        -- そのとき何を繋いでいたかも一緒に残す（後から解釈できるようにするため。
        -- 接続はあとで解除されうるので、参照ではなくスナップショットで持つ）。
        CREATE TABLE source_requests (
          id         TEXT PRIMARY KEY,
          user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          body       TEXT NOT NULL,
          connected  TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL
        );
        CREATE INDEX idx_source_requests_user ON source_requests(user_id);
        """,
        // --- 6: 管理者判定に使う GitHub の login ---
        """
        -- display_name は本名が入りうるので、判定には login を使う。
        -- 管理者の判定は環境変数の許可リストと突き合わせる（read:org を足さないため）。
        ALTER TABLE identities ADD COLUMN login TEXT;
        CREATE INDEX idx_identities_login ON identities(provider, login);
        """,
        // --- 7: 管理画面から管理者を増やせるようにする ---
        """
        -- 環境変数の許可リストは常に有効なままにする（DB を触られても最後の管理者が残る）。
        -- こちらは「許可リストに加えて」管理者にできる仕組み。
        ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0;
        """,
        // --- 8: 残業の内訳（所定・法定・深夜・法定休日）と固定残業の設定 ---
        """
        -- user_settings と分けたのは、推定パラメータの集計（全体の既定値を決める材料）に
        -- 労務条件の行が混ざらないようにするため。既定のまま使う人の行を作りたくない。
        CREATE TABLE work_rules (
        	user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        	scheduled_daily_minutes INTEGER NOT NULL,
        	legal_holiday_dow INTEGER NOT NULL,
        	fixed_overtime_minutes INTEGER NOT NULL,
        	enabled INTEGER NOT NULL DEFAULT 0,
        	updated_at INTEGER NOT NULL
        );
        """,
        // --- 9: 1ソースに複数の接続を持てるようにする ---
        """
        -- UNIQUE (user_id, kind) だと Slack を1ワークスペースしか繋げない。
        -- 掛け持ちの人は複数の常駐先ワークスペースに投稿しているので、そこが丸ごと欠ける。
        --
        -- external_key は接続先を一意に表す自然キー（Slack なら team_id）。
        -- 「同じ接続先を繋ぎ直したら更新、別の接続先なら追加」をこの列で区別する。
        -- 行 ID で区別すると、トークンを貼り直すたびに同じワークスペースが増える。
        CREATE TABLE source_credentials_v2 (
          id           TEXT PRIMARY KEY,
          user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          kind         TEXT NOT NULL,
          external_key TEXT NOT NULL,
          secret       TEXT NOT NULL,
          meta         TEXT NOT NULL DEFAULT '{}',
          created_at   INTEGER NOT NULL,
          updated_at   INTEGER NOT NULL,
          UNIQUE (user_id, kind, external_key)
        );

        -- 既存行の external_key は meta から拾う。空のまま残すと、繋ぎ直したときに
        -- 同じ接続先が2行になってしまう。
        INSERT INTO source_credentials_v2
          (id, user_id, kind, external_key, secret, meta, created_at, updated_at)
        SELECT id, user_id, kind,
               COALESCE(
                 CASE kind
                   WHEN 'slack'   THEN json_extract(meta, '$.teamId')
                   WHEN 'github'  THEN json_extract(meta, '$.installationId')
                   WHEN 'backlog' THEN json_extract(meta, '$.space')
                   ELSE json_extract(meta, '$.baseUrl')
                 END, ''),
               secret, meta, created_at, updated_at
        FROM source_credentials;

        DROP TABLE source_credentials;
        ALTER TABLE source_credentials_v2 RENAME TO source_credentials;
        CREATE INDEX idx_source_credentials_user ON source_credentials(user_id, kind);
        """,
        // --- 10: 稼働日の始まりの時刻 ---
        """
        -- 暦日で切ると深夜まで働いた人の稼働が2日に割れる。既定は 5:00。
        -- 既存行にも 300 を入れる（従来の 0:00 のままにすると、実データで確認済みの
        -- 「0:58 開始・休憩14時間」という行が残ってしまう）。
        ALTER TABLE user_settings ADD COLUMN day_start_minutes INTEGER NOT NULL DEFAULT 300;
        """,
        // --- 11: 稼働表を生成した記録 ---
        """
        -- 早期利用期間の終了条件を「稼働表を1回以上生成したユーザーが30人」と決めた（0006）のに、
        -- 生成をどこにも記録していなかったので数えられなかった。流入から「1枚出せた」までの
        -- 到達率も同じ理由で測れない。告知の前に必要。
        --
        -- **稼働表そのものは保存しない。** 記録するのは「いつ・誰が・どの月を・どのソースで
        -- 生成したか」と「取得できた活動の件数」だけ。件数を持つのは、生成できた人と
        -- 「生成したが空だった人」を区別するため（フェーズ1で一番知りたい差）。
        CREATE TABLE report_runs (
          id          TEXT PRIMARY KEY,
          user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          month       TEXT NOT NULL,
          sources     TEXT NOT NULL DEFAULT '',
          connections INTEGER NOT NULL DEFAULT 0,
          event_count INTEGER NOT NULL DEFAULT 0,
          created_at  INTEGER NOT NULL
        );
        CREATE INDEX idx_report_runs_user ON report_runs(user_id, created_at);
        """,
        // --- 12: サーバー側の小さな状態 ---
        """
        -- 定期通知を「いつまで送ったか」を覚える場所。プロセスのメモリに置くと
        -- Pod が入れ替わるたびに忘れて連投する（デプロイのたびに通知が来る）。
        --
        -- 用途ごとにテーブルを作らず、KV ひとつで受ける。ここに入るのは
        -- **失っても再構成できるもの**だけに限る（利用者のデータは置かない）。
        CREATE TABLE app_state (
          key        TEXT PRIMARY KEY,
          value      TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
        """,
        // --- 13: メールが確認済みかどうか（ログイン手段をまたいで同じ人に紐づけるため） ---
        """
        -- GitHub で登録した人が Google で入り直したとき、別アカウントが作られて
        -- 連携も設定も消えたように見えるのを防ぐ。突き合わせはメールで行うが、
        -- **確認済みのメールでしか紐づけない。** ここを緩めると、他人のメールを名乗るだけで
        -- 既存アカウントに入れてしまう。
        ALTER TABLE identities ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0;

        -- 既存の GitHub の行は確認済みとして扱う。GitHub は未確認のメールを
        -- プロフィールにも primary にも設定できないので、実質すべて確認済み。
        -- ここを 0 のままにすると、既存ユーザーが Google で入った瞬間に
        -- 空のアカウントに落ちる（一番混乱する経路）。
        UPDATE identities SET email_verified = 1 WHERE provider = 'github' AND email IS NOT NULL;

        CREATE INDEX idx_identities_email ON identities(email) WHERE email IS NOT NULL;
        """,
        // --- 14: 到達率のイベント（連携のどこで止まったか） ---
        """
        -- 広告からの登録者が「連携せずに離脱」したとき、連携画面すら見ていないのか、
        -- 試して失敗したのかが分からなかった。対処が全く違う（前者は導線、後者は手順）ので、
        -- 連携まわりの通過点だけをイベントとして記録し、朝のダイジェストで段別に見る。
        --
        -- **入力値は記録しない。** 持つのは「誰が・どの通過点を・どのソースで」だけ。
        -- トークンやエラーメッセージ（URL 等を含みうる）は入れない。
        CREATE TABLE funnel_events (
          id         INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          event      TEXT NOT NULL,
          detail     TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL
        );
        CREATE INDEX idx_funnel_events_created ON funnel_events(created_at);
        """,
        // --- 15: 稼働表を外部から取るための API キー（docs/decisions/0015） ---
        """
        -- 毎日の勤怠入力を cron / GitHub Actions から回すために、稼働表の CSV を
        -- ログイン画面を通さずに取れる口が要る。セッション Cookie を流用させると
        -- 「連携の変更やアカウント削除までできる鍵」を機械に置くことになるので、
        -- 取得しかできない別の鍵を発行する。
        --
        -- **平文は保存しない。** key_hash は SHA-256。キーは256ビットの乱数なので
        -- 総当たりが成立せず、遅いハッシュにする理由がない（決定的なので索引で引ける）。
        -- prefix は画面で見分けるための先頭部分で、それだけでは何もできない。
        -- ユーザーにつき1本（user_id が主キー）。再発行は上書きで、古い鍵は即座に無効になる。
        CREATE TABLE api_keys (
          user_id      TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          key_hash     TEXT NOT NULL UNIQUE,
          prefix       TEXT NOT NULL,
          created_at   INTEGER NOT NULL,
          last_used_at INTEGER
        );
        """,
    ];
}
