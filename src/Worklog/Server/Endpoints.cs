using System.Text;
using System.Text.Json;
using Worklog.Data;
using Worklog.Logic;

namespace Worklog.Server;

/// <summary>
/// 画面を持たない道 (+server.ts) のうち、認証・アカウント・設定・ブラウザのエラーの受け口。
/// SvelteKit と同じく、決めていないメソッドは 405 と Allow を返す
/// </summary>
public static class Endpoints
{
    static readonly string[] AllMethods = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];

    /// <summary>決めていないメソッドに 405 (SvelteKit の「{METHOD} method not allowed」)</summary>
    internal static void MethodNotAllowed(WebApplication app, string path, params string[] allowed)
    {
        // GET があれば HEAD も受ける (SvelteKit の allowed_methods と同じ並び)
        var allow = allowed.Contains("GET") ? [.. allowed, "HEAD"] : allowed;
        app.MapMethods(path, AllMethods.Except(allow), (HttpContext http) =>
        {
            http.Response.StatusCode = 405;
            http.Response.Headers.Allow = string.Join(", ", allow);
            http.Response.ContentType = "text/plain;charset=UTF-8";
            return http.Response.WriteAsync($"{http.Request.Method} method not allowed");
        });
    }

    static readonly string[] GetHead = ["GET", "HEAD"];

    static IResult Redirect(int status, string location) => new RedirectResult(status, location);

    /// <summary>Location を渡したまま返す (Results.Redirect は 302/301 しか出せない)</summary>
    sealed class RedirectResult(int status, string location) : IResult
    {
        public Task ExecuteAsync(HttpContext http)
        {
            Kit.Redirect(http, status, location);
            return Task.CompletedTask;
        }
    }

    static IResult NoContent() => Results.StatusCode(204);

    static async Task<IFormCollection> Form(HttpContext http) => await http.Request.ReadFormAsync();

    static string Field(IFormCollection form, string name, string fallback = "") => form.TryGetValue(name, out var v) && v.Count > 0 ? v[0] ?? fallback : fallback;

    /// <summary>form.get(name) が無いときの Number(null) は 0、あるときは Number(値)</summary>
    static double Num(IFormCollection form, string name) => form.TryGetValue(name, out var v) && v.Count > 0 ? JsNumber.Parse(v[0]) : 0;

    static string WithFlag(string path, string flag) => $"{path}{(path.Contains('?') ? '&' : '?')}{flag}";

    public static void MapServerEndpoints(this WebApplication app)
    {
        MapAuth(app);
        MapAccount(app);
        MapSettings(app);
        MapClientError(app);
        MethodNotAllowed(app, "/auth/github", "GET");
        MethodNotAllowed(app, "/auth/github/callback", "GET");
        MethodNotAllowed(app, "/auth/google", "GET");
        MethodNotAllowed(app, "/auth/google/callback", "GET");
        MethodNotAllowed(app, "/logout", "POST");
        MethodNotAllowed(app, "/account/delete", "POST");
        MethodNotAllowed(app, "/connect/seen", "POST");
        MethodNotAllowed(app, "/settings/defaults", "POST");
        MethodNotAllowed(app, "/settings/work-rules", "POST");
        MethodNotAllowed(app, "/api/client-error", "POST");
#if E2E
        MethodNotAllowed(app, "/auth/e2e", "POST");
#endif
    }

    static void MapAuth(WebApplication app)
    {
        app.MapMethods("/auth/github", GetHead, (HttpContext http, GithubOAuth github) =>
        {
            var state = Crypto.RandomId();
            http.SetCookie(GithubOAuth.StateCookie, state, new() { Secure = http.IsHttps(), MaxAge = 60 * 10 });
            return Redirect(302, github.AuthorizeUrl($"{http.Origin()}/auth/github/callback", state));
        });

        app.MapMethods("/auth/github/callback", GetHead, async (HttpContext http, GithubOAuth github, Auth auth) =>
        {
            var q = http.Request.Query;
            var code = q["code"].FirstOrDefault();
            var state = q["state"].FirstOrDefault();
            var expected = http.GetCookie(GithubOAuth.StateCookie);
            http.DeleteCookie(GithubOAuth.StateCookie);

            if (!string.IsNullOrEmpty(q["error"].FirstOrDefault())) throw new KitError(400, $"GitHub 認可が中断されました: {q["error_description"].FirstOrDefault() ?? ""}");
            if (string.IsNullOrEmpty(code)) throw new KitError(400, "認可コードがありません。");
            if (string.IsNullOrEmpty(state) || state != expected) throw new KitError(400, "state が一致しません。もう一度ログインしてください。");

            var identity = await github.FetchIdentity(code, $"{http.Origin()}/auth/github/callback");
            auth.SignIn(http, auth.UpsertUserByIdentity(identity));
            return Redirect(303, Intent.PostLoginPath(http));
        });

        app.MapMethods("/auth/google", GetHead, (HttpContext http, GoogleLogin google) =>
        {
            var state = Crypto.RandomId();
            http.SetCookie(GoogleLogin.StateCookie, state, new() { Secure = http.IsHttps(), MaxAge = 60 * 10 });
            return Redirect(302, google.AuthorizeUrl($"{http.Origin()}/auth/google/callback", state));
        });

        app.MapMethods("/auth/google/callback", GetHead, async (HttpContext http, GoogleLogin google, Auth auth) =>
        {
            var q = http.Request.Query;
            var code = q["code"].FirstOrDefault();
            var state = q["state"].FirstOrDefault();
            var expected = http.GetCookie(GoogleLogin.StateCookie);
            http.DeleteCookie(GoogleLogin.StateCookie);

            if (!string.IsNullOrEmpty(q["error"].FirstOrDefault())) throw new KitError(400, $"Google の認可が中断されました: {q["error"].FirstOrDefault() ?? ""}");
            if (string.IsNullOrEmpty(code)) throw new KitError(400, "認可コードがありません。");
            if (string.IsNullOrEmpty(state) || state != expected) throw new KitError(400, "state が一致しません。もう一度ログインしてください。");

            var identity = await google.FetchIdentity(code, $"{http.Origin()}/auth/google/callback");
            auth.SignIn(http, auth.UpsertUserByIdentity(identity));
            return Redirect(303, Intent.PostLoginPath(http));
        });

        app.MapPost("/logout", (HttpContext http, Auth auth) =>
        {
            if (http.GetCookie(Auth.SessionCookie) is { } sessionId) auth.DeleteSession(sessionId);
            Auth.ClearSessionCookie(http);
            return Redirect(303, "/");
        });

#if E2E
        // E2E 専用のログイン (GitHub OAuth を CI で通せないため)。E2E のビルドで、E2E_LOGIN_SECRET が一致したときだけ開く
        app.MapPost("/auth/e2e", async (HttpContext http, Settings settings, Auth auth, Db db) =>
        {
            if (settings.E2ELoginSecret is not { } secret) throw new KitError(404, "Not found");
            var form = await Form(http);
            if (Field(form, "secret") != secret) throw new KitError(404, "Not found");

            var email = Field(form, "email", "e2e@example.com");
            var plan = Field(form, "plan", "free") == "pro" ? "pro" : "free";
            var userId = auth.UpsertUserByIdentity(new(
                Field(form, "provider", "github") == "google" ? "google" : "github",
                Field(form, "providerUserId", $"e2e:{email}"),
                Field(form, "login", email.Split('@')[0]),
                email,
                Field(form, "emailVerified", "1") != "0",
                "E2E User",
                null));
            using (var c = db.Open())
                c.Execute("UPDATE users SET plan = @plan, plan_updated_at = @now WHERE id = @userId", new { plan, now = Db.NowSec(), userId });

            auth.SignIn(http, userId);
            return Redirect(303, Intent.PostLoginPath(http));
        });
#endif
    }

    static void MapAccount(WebApplication app)
    {
        // フォームのアクションでなく道にしているのは、削除のあと確実に 303 を返すため
        app.MapPost("/account/delete", async (HttpContext http, Account account, Auth auth) =>
        {
            var user = http.RequireUser();
            var confirm = "";
            try
            {
                if (http.Request.HasFormContentType) confirm = Logic.JsText.Trim(Field(await Form(http), "confirm"));
            }
            catch (InvalidDataException)
            {
                // 本文が無い・壊れているときは確認の失敗として扱う
            }
            catch (IOException)
            {
            }
            if (confirm != (user.Email ?? "delete")) return Redirect(303, "/account?confirm_error=1");

            var sessionId = http.GetCookie(Auth.SessionCookie);
            account.Delete(user.Id);
            if (sessionId is not null) auth.DeleteSession(sessionId);
            Auth.ClearSessionCookie(http);
            return Redirect(303, "/?deleted=1");
        });

        // 連携画面を実際に見たことの記録 (描画のあとブラウザが送る。先読みでは数えない)
        app.MapPost("/connect/seen", (HttpContext http, FunnelEvents funnel) =>
        {
            var user = http.SessionUser() ?? throw new KitError(401);
            funnel.Record(user.Id, FunnelEvents.ConnectView);
            return NoContent();
        });
    }

    static void MapSettings(WebApplication app)
    {
        // 推定のパラメータの既定値を保存・解除する
        app.MapPost("/settings/defaults", async (HttpContext http, UserSettings settings) =>
        {
            var user = http.RequireUser();
            var form = await Form(http);
            var target = LocalPath.Of(Field(form, "next", "/")) ?? "/";
            if (Field(form, "reset").Length > 0)
            {
                settings.Clear(user.Id);
                return Redirect(303, WithFlag(target, "defaults=reset"));
            }
            // 値の検証は Save の側でする (不正な分・タイムゾーンは既定へ落ちる)
            settings.Save(user.Id, Num(form, "break"), Num(form, "perMsg"), Field(form, "tz"), Field(form, "dayStart"));
            return Redirect(303, WithFlag(target, "defaults=saved"));
        });

        // 残業の内訳に使う労務条件を保存・解除する
        app.MapPost("/settings/work-rules", async (HttpContext http, WorkRulesStore rules) =>
        {
            var user = http.RequireUser();
            var form = await Form(http);
            var target = LocalPath.Of(Field(form, "next", "/")) ?? "/";
            if (Field(form, "reset").Length > 0)
            {
                rules.Clear(user.Id);
                return Redirect(303, WithFlag(target, "rules=reset"));
            }
            rules.Save(user.Id, Num(form, "scheduled"), Num(form, "holidayDow"), Num(form, "fixed"), Field(form, "enabled").Length > 0);
            return Redirect(303, WithFlag(target, "rules=saved"));
        });
    }

    /// <summary>ブラウザのエラーの受け口の、件数での制限 (内容に関係なく窓の中で 20 件まで)</summary>
    sealed class ClientErrorWindow
    {
        const long WindowSec = 10 * 60;
        const int MaxPerWindow = 20;
        readonly Lock _lock = new();
        long _start;
        int _count;

        public bool Allow(long now)
        {
            lock (_lock)
            {
                if (now - _start >= WindowSec)
                {
                    _start = now;
                    _count = 0;
                }
                if (_count >= MaxPerWindow) return false;
                _count++;
                return true;
            }
        }
    }

    /// <summary>上限まで読んで、超えたらそこで読むのをやめる (Content-Length の無い送りつけも途中で止める)</summary>
    static async Task<string?> ReadCapped(HttpRequest req, int maxBytes)
    {
        var buf = new byte[maxBytes + 1];
        var total = 0;
        try
        {
            while (true)
            {
                var n = await req.Body.ReadAsync(buf.AsMemory(total, buf.Length - total));
                if (n == 0) break;
                total += n;
                if (total > maxBytes) return null;
            }
        }
        catch (IOException)
        {
            // 切れた・上限 (BadHttpRequestException) を超えた
            return null;
        }
        return Encoding.UTF8.GetString(buf, 0, total);
    }

    static void MapClientError(WebApplication app)
    {
        const int MaxBodyBytes = 8 * 1024;
        var window = new ClientErrorWindow();

        // ログイン前でも受ける。何が弾かれたかを外から見せないよう、いつも 204
        app.MapPost("/api/client-error", async (HttpContext http, Notify notify, ILoggerFactory logs) =>
        {
            // Origin が無いものも弾く (ブラウザなら必ず付く)
            if (http.Request.Headers.Origin.ToString() != http.Origin()) return NoContent();
            if (http.Request.ContentLength > MaxBodyBytes) return NoContent();

            var text = await ReadCapped(http.Request, MaxBodyBytes);
            if (text is null) return NoContent();

            ClientErrorReport? report;
            try
            {
                // JSON.parse は対の無いサロゲートも受けるが、.NET は読めない。U+FFFD に替えてから読む
                using var doc = JsonDocument.Parse(ClientError.ReplaceLoneSurrogates(text));
                report = ClientError.Sanitize(doc.RootElement);
            }
            // 何が来ても 204 で返す
            catch (Exception e) when (e is JsonException or InvalidOperationException)
            {
                return NoContent();
            }
            if (report is null || ClientError.IsNoise(report)) return NoContent();
            if (!window.Allow(Db.NowSec())) return NoContent();

            // 誰のブラウザかは「ログイン済みか」まで。個人の識別子は通知に載せない
            var who = http.SessionUser() is null ? "未ログイン" : "ログイン済み";
            // 例外に包まない (このサーバーのスタックが積まれ、文言が二重になる)
            notify.Error("ブラウザのエラー", $"{report.Message}\n{report.Stack ?? "(スタックなし)"}",
                $"{report.Path} / {report.Kind} / {who}{(report.Ua is { } ua ? $" / {ua}" : "")}");
            logs.CreateLogger("client-error").LogError("[client error] {Group}", ClientError.GroupKey(report));
            return NoContent();
        });
    }
}
