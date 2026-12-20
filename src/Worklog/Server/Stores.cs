using System.Text.Json;
using Worklog.Data;
using Worklog.Logic;

namespace Worklog.Server;

/// <summary>アカウントの削除と期限切れセッションの掃除 (旧 TS 版の lib/server/account.ts)</summary>
public sealed class Account(Db db)
{
    /// <summary>アカウントとひも付く全部を消す (外部キーの ON DELETE CASCADE で全部落ちる)</summary>
    public void Delete(string userId)
    {
        using var c = db.Open();
        c.Execute("BEGIN");
        try
        {
            c.Execute("DELETE FROM users WHERE id = @userId", new { userId });
            c.Execute("COMMIT");
        }
        catch
        {
            c.Execute("ROLLBACK");
            throw;
        }
    }

    /// <summary>期限切れセッションの掃除。消した数</summary>
    public int PurgeExpiredSessions(long nowSec)
    {
        using var c = db.Open();
        return c.Execute("DELETE FROM sessions WHERE expires_at < @nowSec", new { nowSec });
    }
}

/// <summary>API キーの画面向けの情報</summary>
/// <param name="Prefix">見分けるための先頭部分 (wl_ab12cd3)</param>
public sealed record ApiKeyInfo(string Prefix, long CreatedAt, long? LastUsedAt);

/// <summary>
/// 稼働表を外から取るための API キー (旧 TS 版の lib/server/api-keys.ts)。平文は保存せず SHA-256 だけ置く。1 人 1 本
/// </summary>
public sealed class ApiKeys(Db db)
{
    sealed class Row
    {
        public string Prefix { get; set; } = "";
        public long CreatedAt { get; set; }
        public long? LastUsedAt { get; set; }
    }

    public ApiKeyInfo? GetInfo(string userId)
    {
        using var c = db.Open();
        var row = c.Query<Row>("SELECT prefix, created_at, last_used_at FROM api_keys WHERE user_id = @userId", Sql.Args(new { userId })).FirstOrDefault();
        return row is null ? null : new(row.Prefix, row.CreatedAt, row.LastUsedAt);
    }

    /// <summary>発行 (あれば差し替え)。返した平文は画面に出す以外に使わない</summary>
    public string Issue(string userId)
    {
        var key = ApiKey.New();
        using var c = db.Open();
        c.Execute("""
            INSERT INTO api_keys (user_id, key_hash, prefix, created_at, last_used_at)
            VALUES (@userId, @hash, @prefix, @now, NULL)
            ON CONFLICT (user_id)
            DO UPDATE SET key_hash = excluded.key_hash,
                          prefix = excluded.prefix,
                          created_at = excluded.created_at,
                          last_used_at = NULL
            """, new { userId, hash = ApiKey.Hash(key), prefix = ApiKey.KeyPrefix(key), now = Db.NowSec() });
        return key;
    }

    public bool Revoke(string userId)
    {
        using var c = db.Open();
        return c.Execute("DELETE FROM api_keys WHERE user_id = @userId", new { userId }) > 0;
    }

    /// <summary>Authorization ヘッダから人を引く。合わなければ null。使えたら最終利用の時刻を更新する</summary>
    public string? Resolve(string? authorization)
    {
        var key = ApiKey.Bearer(authorization);
        if (key is null) return null;
        using var c = db.Open();
        var userId = c.ExecuteScalar<string?>("SELECT user_id FROM api_keys WHERE key_hash = @hash", Sql.Args(new { hash = ApiKey.Hash(key) }));
        if (userId is null) return null;
        c.Execute("UPDATE api_keys SET last_used_at = @now WHERE user_id = @userId", new { now = Db.NowSec(), userId });
        return userId;
    }
}

/// <summary>プランの判定を DB と環境変数に繋ぐ (旧 TS 版の lib/server/entitlement.ts)。ルールは Logic/Entitlement</summary>
public sealed class Entitlements(Db db, Settings settings)
{
    sealed class ConnRow
    {
        public string Id { get; set; } = "";
        public long CreatedAt { get; set; }
    }

    /// <summary>プラン制限を適用しているか (適用していない制限を画面が告知しないため)</summary>
    public bool PlanLimited => settings.EnforcePlanLimits;

    public string GetPlan(string userId)
    {
        using var c = db.Open();
        return c.ExecuteScalar<string?>("SELECT plan FROM users WHERE id = @userId", Sql.Args(new { userId })) == Plan.Pro ? Plan.Pro : Plan.Free;
    }

    public static string FreeMonthFloor(DateTimeOffset? now = null, string tz = Defaults.Tz) => Entitlement.FreeMonthFloor(now ?? DateTimeOffset.UtcNow, tz);

    public MonthAccess CheckMonthAccess(string plan, string month, DateTimeOffset? now = null, string tz = Defaults.Tz) =>
        Entitlement.CheckMonthAccess(plan, month, now ?? DateTimeOffset.UtcNow, tz, settings.EnforcePlanLimits);

    /// <summary>持てる連携の上限。Pro と制限なしは <see cref="Entitlement.Unlimited"/></summary>
    public int ConnectionLimitFor(string plan) => Entitlement.ConnectionLimit(plan, settings.EnforcePlanLimits);

    /// <summary>いま持っている連携の総数 (種別を問わない)</summary>
    public long ConnectionCount(string userId)
    {
        using var c = db.Open();
        return c.ExecuteScalar<long>("SELECT COUNT(*) AS n FROM source_credentials WHERE user_id = @userId", Sql.Args(new { userId }));
    }

    public bool CanAddConnection(string userId, string plan) => ConnectionCount(userId) < ConnectionLimitFor(plan);

    /// <summary>集計に使ってよい連携の ID。上限を超えた分は落とす (古いものを残す。消しはしない)</summary>
    public HashSet<string> UsableConnections(string userId, string plan)
    {
        using var c = db.Open();
        var rows = c.Query<ConnRow>("SELECT id, created_at FROM source_credentials WHERE user_id = @userId", Sql.Args(new { userId }));
        return Entitlement.UsableConnectionIds(plan, settings.EnforcePlanLimits, rows.Select(r => new ConnectionRef(r.Id, r.CreatedAt)));
    }

    /// <summary>本来ロックされていた月の記録 (制限を適用していないときも残す。enforced で区別)</summary>
    public void RecordPaywallHit(string userId, string requestedMonth)
    {
        using var c = db.Open();
        c.Execute("INSERT INTO paywall_hits (id, user_id, requested_month, enforced, created_at) VALUES (@id, @userId, @requestedMonth, @enforced, @now)",
            new { id = Crypto.RandomId(), userId, requestedMonth, enforced = settings.EnforcePlanLimits ? 1 : 0, now = Db.NowSec() });
    }
}

/// <summary>到達率のイベント (旧 TS 版の lib/server/funnel-events.ts)。入力値は記録しない</summary>
public sealed class FunnelEvents(Db db, ILogger<FunnelEvents> log)
{
    public const string ConnectView = "connect_view";
    public const string ConnectAttempt = "connect_attempt";
    public const string ConnectSuccess = "connect_success";
    public const string ConnectError = "connect_error";

    sealed class TotalRow
    {
        public string Event { get; set; } = "";
        public long Users { get; set; }
    }

    sealed class DetailRow
    {
        public string Event { get; set; } = "";
        public string Detail { get; set; } = "";
        public long Users { get; set; }
    }

    /// <summary>detail はソースの種別だけを入れる。記録の失敗で本来の操作を巻き込まない</summary>
    public void Record(string userId, string ev, string detail = "")
    {
        try
        {
            using var c = db.Open();
            c.Execute("INSERT INTO funnel_events (user_id, event, detail, created_at) VALUES (@userId, @ev, @detail, @now)", new { userId, ev, detail, now = Db.NowSec() });
        }
#pragma warning disable CA1031
        catch (Exception e)
#pragma warning restore CA1031
        {
            log.LogError(e, "[funnel] 記録に失敗");
        }
    }

    /// <summary>直近のイベントを段別に。人数はイベントごとの重複なし</summary>
    public List<ActivityItem> RecentActivity(long sinceSec)
    {
        using var c = db.Open();
        var totals = c.Query<TotalRow>("SELECT event, COUNT(DISTINCT user_id) AS users FROM funnel_events WHERE created_at > @sinceSec GROUP BY event", Sql.Args(new { sinceSec }));
        var details = c.Query<DetailRow>("SELECT event, detail, COUNT(DISTINCT user_id) AS users FROM funnel_events WHERE created_at > @sinceSec AND detail != '' GROUP BY event, detail", Sql.Args(new { sinceSec }));
        return [.. totals.Select(t => new ActivityItem(t.Event, t.Users, [.. details.Where(d => d.Event == t.Event).Select(d => new ActivityDetail(d.Detail, d.Users))]))];
    }
}

/// <summary>連携ソースの要望 (旧 TS 版の lib/server/feedback.ts)。記録するだけで、通知もする</summary>
public sealed class Feedback(Db db, Notify notify)
{
    public const int MaxBodyLength = 500;

    /// <summary>受け付けたら null、だめなら利用者向けの文言</summary>
    public string? RecordSourceRequest(string userId, string body, IReadOnlyList<string> connectedKinds)
    {
        var text = Logic.JsText.Trim(body);
        if (text.Length == 0) return "内容を入力してください。";
        if (text.Length > MaxBodyLength) return $"{MaxBodyLength}文字以内で入力してください。";

        using var c = db.Open();
        c.Execute("INSERT INTO source_requests (id, user_id, body, connected, created_at) VALUES (@id, @userId, @text, @connected, @now)",
            new { id = Crypto.RandomId(), userId, text, connected = string.Join(',', connectedKinds), now = Db.NowSec() });

        var email = c.ExecuteScalar<string?>("SELECT email FROM identities WHERE user_id = @userId LIMIT 1", Sql.Args(new { userId }));
        notify.Event("連携の要望",
        [
            new("接続済み", connectedKinds.Count > 0 ? string.Join(", ", connectedKinds) : "（まだ無い）"),
            new("送信者", Redact.MaskEmail(email)),
        ], body: text, emoji: ":bulb:", color: "#ca8a04");
        return null;
    }
}

/// <summary>
/// 入口の意図 (旧 TS 版の lib/server/intent.ts)。「日報」で来た人をログインのあとも日報の画面へ戻す。値は入口の名前だけ
/// </summary>
public static class Intent
{
    public const string Cookie = "worklog_intent";
    public const string Nippou = "nippou";
    public const string Kadouhyou = "kadouhyou";
    const long MaxAge = 60 * 60 * 24 * 30;

    public static void Remember(HttpContext http, string intent, bool secure) =>
        http.SetCookie(Cookie, intent, new() { Secure = secure, MaxAge = MaxAge });

    /// <summary>ログイン直後に出す画面</summary>
    public static string PostLoginPath(HttpContext http) => http.GetCookie(Cookie) == Nippou ? "/nippou" : "/";
}

/// <summary>稼働表を生成した記録 (旧 TS 版の lib/server/report-log.ts)。稼働表そのものは保存しない</summary>
public sealed class ReportLog(Db db)
{
    public void Record(string userId, string month, IEnumerable<string> sources, long connections, long eventCount)
    {
        using var c = db.Open();
        c.Execute("INSERT INTO report_runs (id, user_id, month, sources, connections, event_count, created_at) VALUES (@id, @userId, @month, @sources, @connections, @eventCount, @now)",
            new { id = Crypto.RandomId(), userId, month, sources = string.Join(',', sources.Order(StringComparer.Ordinal)), connections, eventCount, now = Db.NowSec() });
    }
}

/// <summary>
/// 到達率を毎朝 1 通だけ流す (旧 TS 版の lib/server/digest.ts)。動きの無い日は送らない。
/// 専用のスケジューラは持たず、要求のついでに判定する
/// </summary>
public sealed class DigestSender(Db db, Settings settings, Admin admin, FunnelEvents funnel, Notify notify)
{
    const string DayKey = "digest_last_day";
    const string SnapshotKey = "digest_last_snapshot";

    string? GetState(string key)
    {
        using var c = db.Open();
        return c.ExecuteScalar<string?>("SELECT value FROM app_state WHERE key = @key", Sql.Args(new { key }));
    }

    void SetState(string key, string value)
    {
        using var c = db.Open();
        c.Execute("INSERT INTO app_state (key, value, updated_at) VALUES (@key, @value, @now) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            new { key, value, now = Db.NowSec() });
    }

    FunnelSnapshot? ReadSnapshot()
    {
        var raw = GetState(SnapshotKey);
        if (string.IsNullOrEmpty(raw)) return null;
        try
        {
            using var doc = JsonDocument.Parse(raw);
            var r = doc.RootElement;
            long N(string name) => r.TryGetProperty(name, out var v) && v.TryGetInt64(out var n) ? n : -1;
            return new(N("users"), N("connected"), N("generated"), N("withEvents"), N("runs"));
        }
        catch (JsonException)
        {
            // 形が壊れていたら「前回は無かった」として扱う
            return null;
        }
    }

    public void MaybeSend(long now)
    {
        var day = Digest.DueDay(now, Dates.Zone(settings.DigestTz), settings.DigestHour);
        if (day is null) return;
        if (GetState(DayKey) == day) return;

        // 送る前に日付を記録する。通知が失敗しても、その日のうちに何度も試さない
        SetState(DayKey, day);

        var current = admin.Funnel();
        var previous = ReadSnapshot();
        var activity = funnel.RecentActivity(now - 24 * 3600);

        // 動きの無い日は黙る。前回のスナップショットも更新しない
        if (Digest.SameSnapshot(current, previous) && activity.Count == 0) return;

        SetState(SnapshotKey, Digest.ToJson(current));
        notify.DigestReport(day, Digest.FormatDigest(current, previous) + Digest.FormatActivity(activity), Digest.Diagnose(current));
    }
}
