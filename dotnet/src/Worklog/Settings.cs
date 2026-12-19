namespace Worklog;

/// <summary>
/// 環境変数 (src/env.ts と #lib/server/env.ts)。起動時には落とさず、使う場面で分かりやすいエラーを出す
/// (未設定でもトップページは開けて、何を設定すべきか画面に出せるようにするため)。
/// テストは <see cref="FromEnvironment"/> に辞書の読み手を渡して作る
/// </summary>
public sealed record Settings
{
    public string DatabasePath { get; init; } = "./data/worklog.db";
    public string? EncryptionKey { get; init; }
    /// <summary>プラン制限を適用するか。既定は適用しない ('true' のときだけ)</summary>
    public bool EnforcePlanLimits { get; init; }
    /// <summary>管理画面に入れる GitHub の login かメール (小文字)</summary>
    public IReadOnlyList<string> AdminIdentifiers { get; init; } = [];
    public int DigestHour { get; init; } = 9;
    public string DigestTz { get; init; } = "Asia/Tokyo";
    public string? MattermostWebhookUrl { get; init; }

    public string? GithubClientId { get; init; }
    public string? GithubClientSecret { get; init; }
    public string? GoogleLoginClientId { get; init; }
    public string? GoogleLoginSecret { get; init; }

    public string? GithubAppId { get; init; }
    public string? GithubAppSlug { get; init; }
    public string? GithubAppPrivateKey { get; init; }
    public string? SlackClientId { get; init; }
    public string? SlackClientSecret { get; init; }
    public string? JiraClientId { get; init; }
    public string? JiraClientSecret { get; init; }
    public string? GoogleClientId { get; init; }
    public string? GoogleClientSecret { get; init; }

    /// <summary>前段が Host を書き換える・平文で受けるとき (adapter-bun の HOST_HEADER など)</summary>
    public string? HostHeader { get; init; }
    public string? ProtocolHeader { get; init; }
    public string? AddressHeader { get; init; }
    /// <summary>待ち受けるポート (adapter-bun と同じ PORT。既定 3000)。0 なら空いているもの</summary>
    public int Port { get; init; } = 3000;
    public string Host { get; init; } = "0.0.0.0";

    // --- テスト専用 (E2E がスタブへ向ける。本番では設定しない) ---
    public string? E2ELoginSecret { get; init; }
    public string SlackApiBase { get; init; } = "https://slack.com/api/";
    public string GithubApiBase { get; init; } = "https://api.github.com";
    public string? BacklogApiBase { get; init; }
    public string JiraAuthBase { get; init; } = "https://auth.atlassian.com";
    public string JiraCloudApiBase { get; init; } = "https://api.atlassian.com";
    public string GoogleAuthBase { get; init; } = "https://accounts.google.com";
    public string GoogleTokenBase { get; init; } = "https://oauth2.googleapis.com";
    public string GoogleUserinfoBase { get; init; } = "https://openidconnect.googleapis.com";
    public string GoogleDriveApiBase { get; init; } = "https://www.googleapis.com";
    public string GoogleDriveActivityApiBase { get; init; } = "https://driveactivity.googleapis.com";
    public string GoogleLoginAuthBase { get; init; } = "https://accounts.google.com";
    public string GoogleLoginTokenBase { get; init; } = "https://oauth2.googleapis.com";
    public string GoogleLoginUserinfoBase { get; init; } = "https://openidconnect.googleapis.com";
    /// <summary>CSV の API が Plane を待つ時間 (ms)。E2E のビルドだけ読む</summary>
    public int? ReportApiWaitMs { get; init; }

    /// <summary>
    /// 開発・E2E のビルドか (SvelteKit の <c>dev</c>)。配る実行ファイルでは常に false。
    /// テストのログイン・故障注入・暗号鍵の既定・Cookie の Secure を外すのに使う
    /// </summary>
    public static bool Dev =>
#if E2E
        true;
#else
        false;
#endif

    public static Settings FromEnvironment(Func<string, string?> get)
    {
        // 空の値は未設定と同じに扱う (JS の `env.X || 既定`)
        string? Get(string name) => get(name) is { Length: > 0 } v ? v : null;
        string Or(string name, string fallback) => Get(name) ?? fallback;

        var digestHour = int.TryParse(Get("DIGEST_HOUR"), System.Globalization.NumberStyles.AllowLeadingSign, System.Globalization.CultureInfo.InvariantCulture, out var h) && h is >= 0 and <= 23 ? h : 9;
        var port = int.TryParse(Get("PORT"), System.Globalization.CultureInfo.InvariantCulture, out var p) && p is >= 0 and <= 65535 ? p : 3000;
        int? waitMs = Dev && int.TryParse(Get("REPORT_API_WAIT_MS"), System.Globalization.CultureInfo.InvariantCulture, out var w) && w > 0 ? w : null;

        return new Settings
        {
            DatabasePath = Or("DATABASE_PATH", "./data/worklog.db"),
            EncryptionKey = Get("ENCRYPTION_KEY"),
            EnforcePlanLimits = Get("ENFORCE_PLAN_LIMITS") == "true",
            AdminIdentifiers = (Get("ADMIN_GITHUB_LOGINS") ?? "").Split(',').Select(s => s.Trim().ToLowerInvariant()).Where(s => s.Length > 0).ToArray(),
            DigestHour = digestHour,
            DigestTz = Or("DIGEST_TZ", "Asia/Tokyo"),
            MattermostWebhookUrl = Get("MATTERMOST_WEBHOOK_URL")?.Trim() is { Length: > 0 } hook ? hook : null,
            GithubClientId = Get("GITHUB_CLIENT_ID"),
            GithubClientSecret = Get("GITHUB_CLIENT_SECRET"),
            GoogleLoginClientId = Get("GOOGLE_LOGIN_CLIENT_ID"),
            GoogleLoginSecret = Get("GOOGLE_LOGIN_SECRET"),
            GithubAppId = Get("GITHUB_APP_ID"),
            GithubAppSlug = Get("GITHUB_APP_SLUG"),
            GithubAppPrivateKey = Get("GITHUB_APP_PRIVATE_KEY"),
            SlackClientId = Get("SLACK_CLIENT_ID"),
            SlackClientSecret = Get("SLACK_CLIENT_SECRET"),
            JiraClientId = Get("JIRA_CLIENT_ID"),
            JiraClientSecret = Get("JIRA_CLIENT_SECRET"),
            GoogleClientId = Get("GOOGLE_CLIENT_ID"),
            GoogleClientSecret = Get("GOOGLE_CLIENT_SECRET"),
            HostHeader = Get("HOST_HEADER"),
            ProtocolHeader = Get("PROTOCOL_HEADER"),
            AddressHeader = Get("ADDRESS_HEADER"),
            Port = port,
            Host = Or("HOST", "0.0.0.0"),
            E2ELoginSecret = Dev ? Get("E2E_LOGIN_SECRET") : null,
            SlackApiBase = Or("SLACK_API_BASE", "https://slack.com/api/"),
            GithubApiBase = Or("GITHUB_API_BASE", "https://api.github.com"),
            BacklogApiBase = Get("BACKLOG_API_BASE"),
            JiraAuthBase = Or("JIRA_AUTH_BASE", "https://auth.atlassian.com"),
            JiraCloudApiBase = Or("JIRA_CLOUD_API_BASE", "https://api.atlassian.com"),
            GoogleAuthBase = Or("GOOGLE_AUTH_BASE", "https://accounts.google.com"),
            GoogleTokenBase = Or("GOOGLE_TOKEN_BASE", "https://oauth2.googleapis.com"),
            GoogleUserinfoBase = Or("GOOGLE_USERINFO_BASE", "https://openidconnect.googleapis.com"),
            GoogleDriveApiBase = Or("GOOGLE_DRIVE_API_BASE", "https://www.googleapis.com"),
            GoogleDriveActivityApiBase = Or("GOOGLE_DRIVE_ACTIVITY_API_BASE", "https://driveactivity.googleapis.com"),
            GoogleLoginAuthBase = Or("GOOGLE_LOGIN_AUTH_BASE", "https://accounts.google.com"),
            GoogleLoginTokenBase = Or("GOOGLE_LOGIN_TOKEN_BASE", "https://oauth2.googleapis.com"),
            GoogleLoginUserinfoBase = Or("GOOGLE_LOGIN_USERINFO_BASE", "https://openidconnect.googleapis.com"),
            ReportApiWaitMs = waitMs,
        };
    }

    /// <summary>GitHub OAuth App (ログイン)。未設定なら使う場面で例外</summary>
    public (string ClientId, string ClientSecret) GithubOAuth()
    {
        var id = GithubClientId?.Trim();
        var secret = GithubClientSecret?.Trim();
        if (string.IsNullOrEmpty(id) || string.IsNullOrEmpty(secret))
            throw new InvalidOperationException("GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET が未設定です。compose.override.yml.example を参照してください。");
        return (id, secret);
    }

    /// <summary>資格情報の暗号鍵 (32 バイト)。開発・E2E のビルドでは未設定のとき固定の鍵に落とす</summary>
    public byte[] Key()
    {
        var raw = EncryptionKey?.Trim();
        if (string.IsNullOrEmpty(raw))
        {
            // 開発用の固定キー (Buffer.alloc(32, 'worklog-dev-key') と同じ並び)。これで暗号化したデータを本番へ持ち込まないこと
            if (Dev) return [.. Enumerable.Range(0, 32).Select(i => (byte)"worklog-dev-key"[i % 15])];
            throw new InvalidOperationException("ENCRYPTION_KEY が未設定です。`openssl rand -base64 32` で生成してください。");
        }
        var key = Base64.DecodeLoose(raw);
        if (key.Length != 32)
            throw new InvalidOperationException($"ENCRYPTION_KEY は base64 の32バイトである必要があります (現在 {key.Length} バイト)。");
        return key;
    }

    /// <summary>設定状況を画面の案内に出すため</summary>
    public bool GithubConfigured => GithubClientId is not null && GithubClientSecret is not null;
    public bool GithubAppConfigured => GithubAppId is not null && GithubAppSlug is not null && GithubAppPrivateKey is not null;
    public bool EncryptionKeyConfigured => EncryptionKey is not null || Dev;
}

/// <summary>Node の Buffer.from(s, 'base64') と同じく、壊れた字や欠けた = を気にせず読む</summary>
public static class Base64
{
    public static byte[] DecodeLoose(string s)
    {
        var chars = s.Where(c => char.IsAsciiLetterOrDigit(c) || c is '+' or '/' or '-' or '_').Select(c => c switch { '-' => '+', '_' => '/', _ => c }).ToArray();
        var str = new string(chars);
        // 4 の倍数に足りない分は = を足す。1 文字だけ余るのは捨てる (Node も捨てる)
        if (str.Length % 4 == 1) str = str[..^1];
        str = str.PadRight((str.Length + 3) / 4 * 4, '=');
        return Convert.FromBase64String(str);
    }
}
