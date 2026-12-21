using Worklog.Data;
using Worklog.Logic;

namespace Worklog.Server;

public sealed class KindCount
{
    public string Kind { get; set; } = "";
    public long N { get; set; }
}

public sealed record AdminOverview(long Users, long Pro, IReadOnlyList<KindCount> Connections, long SettingsSaved, FunnelSnapshot Funnel);

public sealed class AdminUserRow
{
    public string Id { get; set; } = "";
    public string? Email { get; set; }
    public string? Login { get; set; }
    /// <summary>ログイン手段 (カンマ区切り)。github,google のように入る</summary>
    public string? Providers { get; set; }
    public string Plan { get; set; } = "";
    public string? Kinds { get; set; }
    public long IsAdmin { get; set; }
    public long CreatedAt { get; set; }
}

public sealed class SourceRequestRow
{
    public string Id { get; set; } = "";
    public string Body { get; set; } = "";
    public string Connected { get; set; } = "";
    public string? Email { get; set; }
    public long CreatedAt { get; set; }
}

public sealed class PaywallMonthRow
{
    public string Month { get; set; } = "";
    public long N { get; set; }
    public long Enforced { get; set; }
}

public sealed class SettingsDistributionRow
{
    public long BreakMinutes { get; set; }
    public long PerMsg { get; set; }
    public long N { get; set; }
}

/// <summary>
/// 管理画面 (旧 TS 版の lib/server/admin.ts)。資格情報は一切出さない (meta だけ)。復号する道もここには置かない
/// </summary>
public sealed class Admin(Db db, Settings settings)
{
    /// <summary>環境変数の許可リストにいるか (login かメールのどちらかが一致すれば)。DB を触られても消えない最後の砦</summary>
    public bool IsAllowlisted(SessionUser? user)
    {
        if (user is null) return false;
        return new[] { user.Login, user.Email }.Where(v => !string.IsNullOrEmpty(v)).Any(v => settings.AdminIdentifiers.Contains(v!.ToLowerInvariant()));
    }

    public bool IsAdmin(SessionUser? user)
    {
        if (user is null) return false;
        if (IsAllowlisted(user)) return true;
        using var c = db.Open();
        return c.ExecuteScalar<long?>("SELECT is_admin FROM users WHERE id = @Id", Sql.Args(new { user.Id })) is > 0;
    }

    /// <summary>管理者の付け外し。自分自身は変えられない。うまくいけば null、だめなら文言</summary>
    public string? SetAdminFlag(SessionUser actor, string targetUserId, bool grant)
    {
        if (targetUserId == actor.Id) return "自分自身の権限は変更できません。";
        using var c = db.Open();
        if (c.ExecuteScalar<long?>("SELECT 1 AS hit FROM users WHERE id = @targetUserId", Sql.Args(new { targetUserId })) is null) return "対象のユーザーが見つかりません。";
        c.Execute("UPDATE users SET is_admin = @flag WHERE id = @targetUserId", new { flag = grant ? 1 : 0, targetUserId });
        return null;
    }

    public AdminOverview Overview()
    {
        using var c = db.Open();
        return new(
            c.ExecuteScalar<long>("SELECT COUNT(*) AS n FROM users"),
            c.ExecuteScalar<long>("SELECT COUNT(*) AS n FROM users WHERE plan = 'pro'"),
            c.Query<KindCount>("SELECT kind, COUNT(*) AS n FROM source_credentials GROUP BY kind ORDER BY n DESC"),
            c.ExecuteScalar<long>("SELECT COUNT(*) AS n FROM user_settings"),
            Funnel());
    }

    /// <summary>登録から「使える 1 枚が出せた」までの落ち方</summary>
    public FunnelSnapshot Funnel()
    {
        using var c = db.Open();
        return new(
            c.ExecuteScalar<long>("SELECT COUNT(*) AS n FROM users"),
            c.ExecuteScalar<long>("SELECT COUNT(DISTINCT user_id) AS n FROM source_credentials"),
            c.ExecuteScalar<long>("SELECT COUNT(DISTINCT user_id) AS n FROM report_runs"),
            c.ExecuteScalar<long>("SELECT COUNT(DISTINCT user_id) AS n FROM report_runs WHERE event_count > 0"),
            c.ExecuteScalar<long>("SELECT COUNT(*) AS n FROM report_runs"));
    }

    /// <summary>要望。JOIN しない (1 人が複数のログイン手段を持つと 2 行に増える)</summary>
    public List<SourceRequestRow> SourceRequests(int limit = 100)
    {
        using var c = db.Open();
        return c.Query<SourceRequestRow>("""
            SELECT r.id, r.body, r.connected, r.created_at AS createdAt,
                   (SELECT email FROM identities WHERE user_id = r.user_id AND email IS NOT NULL
                      ORDER BY created_at LIMIT 1) AS email
            FROM source_requests r
            ORDER BY r.created_at DESC
            LIMIT @limit
            """, Sql.Args(new { limit }));
    }

    /// <summary>「壁を立てていたら何人が当たったか」</summary>
    public List<PaywallMonthRow> PaywallByMonth()
    {
        using var c = db.Open();
        return c.Query<PaywallMonthRow>("SELECT requested_month AS month, COUNT(*) AS n, MAX(enforced) AS enforced FROM paywall_hits GROUP BY requested_month ORDER BY requested_month DESC LIMIT 24");
    }

    /// <summary>推定のパラメータの分布 (既定値を見直すかの判断に使う。自動では反映しない)</summary>
    public List<SettingsDistributionRow> SettingsDistribution()
    {
        using var c = db.Open();
        return c.Query<SettingsDistributionRow>("SELECT break_minutes AS breakMinutes, per_msg_minutes AS perMsg, COUNT(*) AS n FROM user_settings GROUP BY 1, 2 ORDER BY n DESC");
    }

    /// <summary>直近のユーザー。identities を JOIN しない (1 人が 2 行になる)。相関サブクエリで 1 人 1 行に潰す</summary>
    public List<AdminUserRow> RecentUsers(int limit = 50)
    {
        using var c = db.Open();
        return c.Query<AdminUserRow>("""
            SELECT u.id,
                   (SELECT email FROM identities WHERE user_id = u.id AND email IS NOT NULL
                      ORDER BY created_at LIMIT 1) AS email,
                   (SELECT login FROM identities WHERE user_id = u.id AND login IS NOT NULL
                      ORDER BY created_at LIMIT 1) AS login,
                   (SELECT GROUP_CONCAT(provider) FROM identities WHERE user_id = u.id) AS providers,
                   u.plan,
                   (SELECT GROUP_CONCAT(kind) FROM source_credentials c WHERE c.user_id = u.id) AS kinds,
                   u.is_admin AS isAdmin, u.created_at AS createdAt
            FROM users u
            ORDER BY u.created_at DESC
            LIMIT @limit
            """, Sql.Args(new { limit }));
    }

    /// <summary>要望を消す (対応したものを手で消していく)</summary>
    public bool DeleteSourceRequest(string id)
    {
        using var c = db.Open();
        return c.Execute("DELETE FROM source_requests WHERE id = @id", new { id }) > 0;
    }
}
