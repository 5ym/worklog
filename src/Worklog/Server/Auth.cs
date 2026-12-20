using Microsoft.Data.Sqlite;
using Worklog.Data;
using Worklog.Logic;

namespace Worklog.Server;

/// <summary>ログイン中の人 (auth.ts の SessionUser)</summary>
/// <param name="Login">GitHub の login。管理者の判定に使う (表示名は本名が入りうるので使わない)</param>
public sealed record SessionUser(string Id, string? Email, string? DisplayName, string? AvatarUrl, string? Login);

/// <summary>外のログイン手段の ID (auth.ts の ExternalIdentity)</summary>
/// <param name="Provider">'github' か 'google'</param>
/// <param name="EmailVerified">メールが提供元で確認済みか。紐づけの可否がここで決まる</param>
public sealed record ExternalIdentity(string Provider, string ProviderUserId, string? Login, string? Email, bool EmailVerified, string? DisplayName, string? AvatarUrl);

/// <summary>ログインとセッション (旧 TS 版の lib/server/auth.ts)</summary>
public sealed class Auth(Db db, Notify notify)
{
    public const string SessionCookie = "worklog_session";
    const long SessionTtlSec = 60 * 60 * 24 * 30; // 30 日

    sealed class SessionRow
    {
        public string UserId { get; set; } = "";
        public long ExpiresAt { get; set; }
        public string? Email { get; set; }
        public string? DisplayName { get; set; }
        public string? AvatarUrl { get; set; }
        public string? Login { get; set; }
    }

    /// <summary>
    /// 外の ID で人を引く。無ければ users と identities を作る。
    /// 別の手段で登録済みの人なら、両方のメールが確認済みのときだけ同じ人に足す (緩めると乗っ取りの道になる)
    /// </summary>
    public string UpsertUserByIdentity(ExternalIdentity identity)
    {
        using var c = db.Open();
        var now = Db.NowSec();
        // 引いて無ければ作る、を 1 つの書き込みにまとめる (同じ人の同時のログインで users が 2 行できないように)
        c.Execute("BEGIN IMMEDIATE");
        string userId;
        bool created;
        try
        {
            (userId, created) = Upsert(c, identity, now);
            c.Execute("COMMIT");
        }
        catch
        {
            c.Execute("ROLLBACK");
            throw;
        }
        if (!created) return userId;

        // 新規登録を知らせる (ログインは知らせない)。通算の人数を添える
        var total = c.ExecuteScalar<long>("SELECT COUNT(*) AS n FROM users");
        notify.Event("新規登録",
        [
            new("通算", $"{total} 人目"),
            new("認証", identity.Provider),
            new("表示名", identity.Login ?? identity.DisplayName ?? "(なし)"),
            new("メール", Redact.MaskEmail(identity.Email)),
        ]);
        return userId;
    }

    /// <summary>行を引くか作る。新しい人を作ったときだけ created</summary>
    static (string UserId, bool Created) Upsert(SqliteConnection c, ExternalIdentity identity, long now)
    {
        var existing = c.ExecuteScalar<string?>("SELECT user_id FROM identities WHERE provider = @Provider AND provider_user_id = @ProviderUserId", Sql.Args(new { identity.Provider, identity.ProviderUserId }));
        if (existing is not null)
        {
            c.Execute("""
                UPDATE identities SET email = @Email, display_name = @DisplayName, avatar_url = @AvatarUrl, login = @Login, email_verified = @verified
                WHERE provider = @Provider AND provider_user_id = @ProviderUserId
                """, new { identity.Email, identity.DisplayName, identity.AvatarUrl, identity.Login, verified = identity.EmailVerified ? 1 : 0, identity.Provider, identity.ProviderUserId });
            return (existing, false);
        }

        var linked = identity.EmailVerified && !string.IsNullOrEmpty(identity.Email)
            ? c.ExecuteScalar<string?>("SELECT user_id FROM identities WHERE email = @Email AND email_verified = 1 ORDER BY created_at LIMIT 1", Sql.Args(new { identity.Email }))
            : null;

        var userId = linked ?? Crypto.RandomId();
        if (linked is null) c.Execute("INSERT INTO users (id, created_at) VALUES (@userId, @now)", new { userId, now });
        c.Execute("""
            INSERT INTO identities (id, user_id, provider, provider_user_id, email, display_name, avatar_url, login, email_verified, created_at)
            VALUES (@id, @userId, @Provider, @ProviderUserId, @Email, @DisplayName, @AvatarUrl, @Login, @verified, @now)
            """, new { id = Crypto.RandomId(), userId, identity.Provider, identity.ProviderUserId, identity.Email, identity.DisplayName, identity.AvatarUrl, identity.Login, verified = identity.EmailVerified ? 1 : 0, now });

        // 既存のアカウントに足しただけなら登録ではない
        return (userId, linked is null);
    }

    public (string Id, long ExpiresAt) CreateSession(string userId)
    {
        var id = Crypto.RandomId(32);
        var expiresAt = Db.NowSec() + SessionTtlSec;
        using var c = db.Open();
        c.Execute("INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (@id, @userId, @expiresAt, @now)", new { id, userId, expiresAt, now = Db.NowSec() });
        return (id, expiresAt);
    }

    public SessionUser? ResolveSession(string? sessionId)
    {
        if (string.IsNullOrEmpty(sessionId)) return null;
        using var c = db.Open();
        var row = c.Query<SessionRow>("""
            SELECT s.user_id, s.expires_at, i.email, i.display_name, i.avatar_url, i.login
            FROM sessions s
            JOIN identities i ON i.user_id = s.user_id
            WHERE s.id = @sessionId
            ORDER BY i.created_at ASC
            LIMIT 1
            """, Sql.Args(new { sessionId })).FirstOrDefault();
        if (row is null) return null;
        if (row.ExpiresAt < Db.NowSec())
        {
            c.Execute("DELETE FROM sessions WHERE id = @sessionId", new { sessionId });
            return null;
        }
        return new(row.UserId, row.Email, row.DisplayName, row.AvatarUrl, row.Login);
    }

    public void DeleteSession(string sessionId)
    {
        using var c = db.Open();
        c.Execute("DELETE FROM sessions WHERE id = @sessionId", new { sessionId });
    }

    public void SetSessionCookie(HttpContext http, string id, long expiresAt) =>
        http.SetCookie(SessionCookie, id, new() { Secure = !Settings.Dev, Expires = DateTimeOffset.FromUnixTimeSeconds(expiresAt) });

    public static void ClearSessionCookie(HttpContext http) => http.DeleteCookie(SessionCookie);

    /// <summary>ログインしてセッションの Cookie を置く (OAuth の戻りと E2E のログインで共通)</summary>
    public void SignIn(HttpContext http, string userId)
    {
        var (id, expiresAt) = CreateSession(userId);
        SetSessionCookie(http, id, expiresAt);
    }

}

/// <summary>要求ごとのログイン中の人 (locals.user)</summary>
public static class SessionUserAccess
{
    const string Key = "worklog.user";

    /// <summary>ログインしていなければ null</summary>
    public static SessionUser? SessionUser(this HttpContext http) => http.Items[Key] as SessionUser;

    internal static void SetSessionUser(this HttpContext http, SessionUser? user) => http.Items[Key] = user;

    /// <summary>ログインしていなければ / へ 303 (redirect(303, '/'))</summary>
    public static SessionUser RequireUser(this HttpContext http) => http.SessionUser() ?? throw new KitRedirect(303, "/");
}
