using System.Text;
using System.Text.Json;
using Worklog.Logic;
using Worklog.Sources;

namespace Worklog.Server;

/// <summary>
/// 取得ソースまわりの画面を持たない道: CSV の API・/reports の寄せ・連携の OAuth (install / callback)。
/// SvelteKit と同じく、決めていないメソッドは 405 と Allow を返す
/// </summary>
public static class SourceEndpoints
{
    static readonly string[] AllMethods = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];
    static readonly string[] GetHead = ["GET", "HEAD"];

    /// <summary>
    /// Plane を待つ時間。前段の Cloudflare が 100 秒、経路が 110 秒で切るので、他のソースと応答の分を残して 75 秒
    /// </summary>
    const int WaitMs = 75_000;
    /// <summary>503 のときに勧める待ち時間。裏の取得は Plane の枠で 1 分に 60 回ずつ進む</summary>
    const int RetryAfterS = 60;

    static void MethodNotAllowed(WebApplication app, string path, params string[] allowed)
    {
        var allow = allowed.Contains("GET") ? [.. allowed, "HEAD"] : allowed;
        app.MapMethods(path, AllMethods.Except(allow), (HttpContext http) =>
        {
            http.Response.StatusCode = 405;
            http.Response.Headers.Allow = string.Join(", ", allow);
            http.Response.ContentType = "text/plain;charset=UTF-8";
            return http.Response.WriteAsync($"{http.Request.Method} method not allowed");
        });
    }

    /// <summary>Location を渡したまま返す。例外で抜けると直前に書いた Cookie が消えるので値で返す</summary>
    sealed class RedirectResult(int status, string location) : IResult
    {
        public Task ExecuteAsync(HttpContext http)
        {
            Kit.Redirect(http, status, location);
            return Task.CompletedTask;
        }
    }

    static IResult Redirect(string location) => new RedirectResult(303, location);

    static string? Query(HttpContext http, string name) => http.Request.Query.TryGetValue(name, out var v) && v.Count > 0 ? v[0] : null;

    public static void MapSourceEndpoints(this WebApplication app)
    {
        MapReportApi(app);
        MapReportsRedirect(app);
        MapGithub(app);
        MapGoogle(app);
        MapJira(app);
        MapSlack(app);
        MethodNotAllowed(app, "/api/reports/{month}.csv", "GET");
        foreach (var kind in new[] { "github", "google", "jira", "slack" })
        {
            MethodNotAllowed(app, $"/connect/{kind}/install", "GET");
            MethodNotAllowed(app, $"/connect/{kind}/callback", "GET");
        }
    }

    /// <summary>{ error } の JSON (json() と同じく application/json)。中身は定型文だけ</summary>
    static async Task Deny(HttpContext http, int status, string error, params (string Name, string Value)[] headers)
    {
        http.Response.StatusCode = status;
        http.Response.ContentType = "application/json";
        http.Response.Headers.CacheControl = "private, no-store";
        foreach (var (name, value) in headers) http.Response.Headers[name] = value;
        using var ms = new MemoryStream();
        using (var w = new Utf8JsonWriter(ms, new() { Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping }))
        {
            w.WriteStartObject();
            w.WriteString("error", error);
            w.WriteEndObject();
        }
        await http.Response.Body.WriteAsync(ms.ToArray());
    }

    /// <summary>
    /// 稼働表の CSV を API キーで取る (api/reports/[month].csv)。画面の「CSV をダウンロード」と同じものを返す。
    /// 認証は Bearer だけで Cookie は見ない。欠けた CSV は返さない (待ちきれなければ 503、失敗は 502)
    /// </summary>
    static void MapReportApi(WebApplication app)
    {
        app.MapMethods("/api/reports/{month}.csv", GetHead, async (HttpContext http, string month, Settings settings, ApiKeys apiKeys, Connections connections,
            Entitlements entitlements, UserSettings userSettings, Reports reports, Notify notify, ILogger<Reports> log) =>
        {
            var userId = apiKeys.Resolve(http.Request.Headers.Authorization.FirstOrDefault());
            if (userId is null)
            {
                await Deny(http, 401, "API キーが必要です。アカウント画面で発行し、Authorization: Bearer で送ってください。", ("WWW-Authenticate", "Bearer realm=\"worklog\""));
                return;
            }

            if (!Dates.IsValidMonth(month))
            {
                await Deny(http, 400, "月は YYYY-MM 形式で指定してください。");
                return;
            }
            if (!connections.Summary(userId).HasAny)
            {
                await Deny(http, 409, "サービスが1つも接続されていません。連携画面で接続してください。");
                return;
            }

            var plan = entitlements.GetPlan(userId);
            var access = entitlements.CheckMonthAccess(plan, month);
            if (access.Future)
            {
                await Deny(http, 400, "まだ来ていない月の稼働表は作れません。");
                return;
            }
            // 画面と同じく、壁に当たった事実は残す (どれだけ遡りたいかの需要データ)
            if (access.WouldBeLocked) entitlements.RecordPaywallHit(userId, month);
            if (!access.Allowed)
            {
                await Deny(http, 402, $"{month} は Pro の対象です。Free で作れるのは {access.Floor} 以降です。");
                return;
            }

            // REPORT_API_WAIT_MS は E2E が「待ちきれない」を短く起こす用で、本番ビルドでは読まない
            var waitMs = Settings.Dev && settings.ReportApiWaitMs is int w && w > 0 ? Math.Min(w, WaitMs) : WaitMs;
            var p = Reports.ParseParams(month, http.Request.Query, userSettings.GetEffectiveDefaults(userId)) with { PlaneDeadlineMs = waitMs };
            Report report;
            try
            {
                report = await reports.Generate(userId, p, plan);
            }
#pragma warning disable CA1031 // ソース単位の失敗は拾ってあるので、ここは想定外。画面と同じ扱い
            catch (Exception e)
#pragma warning restore CA1031
            {
                log.LogError(e, "[api/reports]");
                notify.Error("稼働表の集計に失敗 (API)", e, $"/api/reports/{month}.csv");
                await Deny(http, 500, "集計中にエラーが発生しました。時間をおいて再試行してください。");
                return;
            }

            // 欠けた稼働表は 200 で返さない。読む側は打刻としてそのまま申請するので、欠けた分だけ勤怠が間違う
            var pending = report.Sources.Where(s => s.Pending is not null && s.Error is null).ToList();
            if (pending.Count > 0)
            {
                var progress = string.Join('、', pending.Select(s => $"{Logic.Sources.LabelOf(s.Kind)} {s.Pending!.Done}/{s.Pending.Total}"));
                log.LogInformation("[api/reports] {Month} 途中なので 503 ({Progress})", month, progress);
                await Deny(http, 503, $"取得が終わっていません（{progress}）。裏で取得を続けているので、{RetryAfterS} 秒ほどおいて取り直してください。", ("Retry-After", RetryAfterS.ToString(System.Globalization.CultureInfo.InvariantCulture)));
                return;
            }
            var failed = report.Sources.Where(s => s.Error is not null).ToList();
            if (failed.Count > 0)
            {
                // 中身 (s.Error) は返さない。トークン等が混ざりうる。理由は画面で見られる
                await Deny(http, 502, $"{string.Join('、', failed.Select(s => Logic.Sources.LabelOf(s.Kind)))} の取得に失敗しました。稼働表の画面で理由を確かめてください。");
                return;
            }

            http.Response.ContentType = "text/csv; charset=utf-8";
            http.Response.Headers.ContentDisposition = $"attachment; filename=\"worklog-{month}.csv\"";
            // 稼働表は保存しない (プライバシーポリシー)。途中の CDN にも残させない
            http.Response.Headers.CacheControl = "private, no-store";
            await http.Response.WriteAsync(report.ToCsv(), Encoding.UTF8);
        });
    }

    /// <summary>URLSearchParams と同じ読み方で、生のクエリを並びのまま (名前, 値) にする</summary>
    static List<KeyValuePair<string, string>> SearchParams(string rawQuery)
    {
        var q = rawQuery.StartsWith('?') ? rawQuery[1..] : rawQuery;
        var list = new List<KeyValuePair<string, string>>();
        foreach (var part in q.Split('&'))
        {
            if (part.Length == 0) continue;
            var i = part.IndexOf('=', StringComparison.Ordinal);
            var (k, v) = i < 0 ? (part, "") : (part[..i], part[(i + 1)..]);
            list.Add(new(Decode(k), Decode(v)));
        }
        return list;

        static string Decode(string s)
        {
            s = s.Replace('+', ' ');
            try { return Uri.UnescapeDataString(s); }
            catch (UriFormatException) { return s; }
        }
    }

    /// <summary>トップのフォームは GET /reports?month=YYYY-MM で来るので、正規の URL へ寄せる (reports/+page.server.ts)</summary>
    static void MapReportsRedirect(WebApplication app)
    {
        app.MapMethods("/reports", GetHead, (HttpContext http) =>
        {
            var ps = SearchParams(http.Request.QueryString.Value ?? "");
            var month = ps.FirstOrDefault(p => p.Key == "month").Value ?? "";
            var target = Dates.IsValidMonth(month) ? month : Dates.PreviousMonth(DateTimeOffset.UtcNow, Defaults.Tz);
            var query = Js.FormEncode(ps.Where(p => p.Key != "month"));
            return Redirect($"/reports/{target}{(query.Length > 0 ? $"?{query}" : "")}");
        }).WithMetadata(PageRoute.Instance);
    }

    /// <summary>install の state を置く (戻り先の照合用)</summary>
    static string PutState(HttpContext http, string cookie)
    {
        var state = Crypto.RandomId();
        http.SetCookie(cookie, state, new() { Secure = http.IsHttps(), MaxAge = 600 });
        return state;
    }

    /// <summary>callback の state を照合する。state 不一致は他人の認可を本人に結び付けられる経路になる</summary>
    static bool StateMatches(HttpContext http, string cookie)
    {
        var expected = http.GetCookie(cookie);
        http.DeleteCookie(cookie);
        var state = Query(http, "state");
        return !string.IsNullOrEmpty(expected) && !string.IsNullOrEmpty(state) && state == expected;
    }

    static void MapGithub(WebApplication app)
    {
        // GitHub App のインストール画面へ送る
        app.MapMethods("/connect/github/install", GetHead, (HttpContext http, GithubApp githubApp, GithubSource github, Entitlements entitlements, FunnelEvents funnel) =>
        {
            var user = http.RequireUser();
            // ボタンを押した事実。この先は抜けるので必ずここで記録する
            funnel.Record(user.Id, FunnelEvents.ConnectAttempt, SourceKind.Github);
            // 既にインストール済みなら「入れ直し・対象リポジトリの変更」なので上限に数えない
            var already = github.List(user.Id).Count > 0;
            if (!already && !entitlements.CanAddConnection(user.Id, entitlements.GetPlan(user.Id)))
            {
                funnel.Record(user.Id, FunnelEvents.ConnectError, SourceKind.Github);
                return Redirect("/connect?github_error=pro");
            }
            if (!githubApp.IsConfigured) return Redirect("/connect?github_error=unconfigured");
            return Redirect(githubApp.InstallUrl(PutState(http, GithubApp.InstallStateCookie)));
        });

        // Setup URL。GitHub の App 設定に同じ URL を登録し、"Redirect on update" も有効にしておく
        app.MapMethods("/connect/github/callback", GetHead, async (HttpContext http, GithubSource github, Entitlements entitlements, FunnelEvents funnel) =>
        {
            var user = http.RequireUser();
            if (!StateMatches(http, GithubApp.InstallStateCookie)) return Redirect("/connect?github_error=state");

            // 既にインストール済みなら上限に数えない
            var already = github.List(user.Id).Count > 0;
            if (!already && !entitlements.CanAddConnection(user.Id, entitlements.GetPlan(user.Id))) return Redirect("/connect?github_error=pro");

            var installationId = Query(http, "installation_id");
            if (string.IsNullOrEmpty(installationId))
            {
                funnel.Record(user.Id, FunnelEvents.ConnectError, SourceKind.Github);
                return Redirect("/connect?github_error=cancelled");
            }

            try
            {
                await github.ConnectInstallation(user.Id, installationId, user.Login ?? "");
            }
#pragma warning disable CA1031 // 失敗の文言は連携の画面に出す
            catch (Exception e)
#pragma warning restore CA1031
            {
                funnel.Record(user.Id, FunnelEvents.ConnectError, SourceKind.Github);
                return Redirect($"/connect?github_error={Js.EncodeURIComponent(e.Message)}");
            }

            funnel.Record(user.Id, FunnelEvents.ConnectSuccess, SourceKind.Github);
            return Redirect("/connect?github=connected");
        });
    }

    static void MapGoogle(WebApplication app)
    {
        app.MapMethods("/connect/google/install", GetHead, (HttpContext http, GoogleOAuth oauth, GoogleSource google, Entitlements entitlements, FunnelEvents funnel) =>
        {
            var user = http.RequireUser();
            funnel.Record(user.Id, FunnelEvents.ConnectAttempt, SourceKind.Google);
            if (!oauth.IsConfigured) return Redirect("/connect?google_error=unconfigured");

            // 既に繋いでいるなら「認可し直し」なので上限に数えない (テストモードでは 7 日ごとに繋ぎ直す)
            var already = google.List(user.Id).Count > 0;
            if (!already && !entitlements.CanAddConnection(user.Id, entitlements.GetPlan(user.Id)))
            {
                funnel.Record(user.Id, FunnelEvents.ConnectError, SourceKind.Google);
                return Redirect("/connect?google_error=pro");
            }

            var state = PutState(http, GoogleOAuth.StateCookie);
            return Redirect(oauth.AuthorizeUrl($"{http.Origin()}/connect/google/callback", state));
        });

        // Cloud Console の「承認済みのリダイレクト URI」にこの URL を登録する
        app.MapMethods("/connect/google/callback", GetHead, async (HttpContext http, GoogleOAuth oauth, GoogleSource google, FunnelEvents funnel, Notify notify) =>
        {
            var user = http.RequireUser();
            if (!StateMatches(http, GoogleOAuth.StateCookie)) return Redirect("/connect?google_error=state");

            var code = Query(http, "code");
            if (string.IsNullOrEmpty(code))
            {
                funnel.Record(user.Id, FunnelEvents.ConnectError, SourceKind.Google);
                return Redirect("/connect?google_error=cancelled");
            }

            try
            {
                var tokens = await oauth.ExchangeCode(code, $"{http.Origin()}/connect/google/callback");
                await google.Connect(user.Id, tokens);
            }
#pragma warning disable CA1031 // 失敗の文言は連携の画面に出す
            catch (Exception e) when (e is not (KitRedirect or KitError))
#pragma warning restore CA1031
            {
                funnel.Record(user.Id, FunnelEvents.ConnectError, SourceKind.Google);
                notify.ConnectFailure(SourceKind.Google, user.Email, e.Message);
                return Redirect($"/connect?google_error={Js.EncodeURIComponent(e.Message)}");
            }

            funnel.Record(user.Id, FunnelEvents.ConnectSuccess, SourceKind.Google);
            return Redirect("/connect?google=connected");
        });
    }

    static void MapJira(WebApplication app)
    {
        app.MapMethods("/connect/jira/install", GetHead, (HttpContext http, JiraOAuth oauth, JiraSource jira, Entitlements entitlements, FunnelEvents funnel) =>
        {
            var user = http.RequireUser();
            funnel.Record(user.Id, FunnelEvents.ConnectAttempt, SourceKind.Jira);
            if (!oauth.IsConfigured) return Redirect("/connect?jira_error=unconfigured");

            // 既に繋いでいるなら「認可し直し」なので上限に数えない
            var already = jira.List(user.Id).Count > 0;
            if (!already && !entitlements.CanAddConnection(user.Id, entitlements.GetPlan(user.Id)))
            {
                funnel.Record(user.Id, FunnelEvents.ConnectError, SourceKind.Jira);
                return Redirect("/connect?jira_error=pro");
            }

            var state = PutState(http, JiraOAuth.StateCookie);
            return Redirect(oauth.AuthorizeUrl($"{http.Origin()}/connect/jira/callback", state));
        });

        // 開発者コンソールの Callback URL にこの URL を登録する。1 回の認可で複数サイトを選べるので、サイトごとに 1 接続
        app.MapMethods("/connect/jira/callback", GetHead, async (HttpContext http, JiraOAuth oauth, JiraSource jira, FunnelEvents funnel, Notify notify) =>
        {
            var user = http.RequireUser();
            if (!StateMatches(http, JiraOAuth.StateCookie)) return Redirect("/connect?jira_error=state");

            var code = Query(http, "code");
            if (string.IsNullOrEmpty(code))
            {
                funnel.Record(user.Id, FunnelEvents.ConnectError, SourceKind.Jira);
                return Redirect("/connect?jira_error=cancelled");
            }

            try
            {
                var tokens = await oauth.ExchangeCode(code, $"{http.Origin()}/connect/jira/callback");
                var sites = await oauth.AccessibleSites(tokens.AccessToken);
                if (sites.Count == 0)
                {
                    funnel.Record(user.Id, FunnelEvents.ConnectError, SourceKind.Jira);
                    return Redirect("/connect?jira_error=nosite");
                }
                await jira.ConnectOAuth(user.Id, tokens, sites);
            }
#pragma warning disable CA1031 // 失敗の文言は連携の画面に出す
            catch (Exception e) when (e is not (KitRedirect or KitError))
#pragma warning restore CA1031
            {
                funnel.Record(user.Id, FunnelEvents.ConnectError, SourceKind.Jira);
                notify.ConnectFailure(SourceKind.Jira, user.Email, e.Message);
                return Redirect($"/connect?jira_error={Js.EncodeURIComponent(e.Message)}");
            }

            funnel.Record(user.Id, FunnelEvents.ConnectSuccess, SourceKind.Jira);
            return Redirect("/connect?jira=connected");
        });
    }

    static void MapSlack(WebApplication app)
    {
        app.MapMethods("/connect/slack/install", GetHead, (HttpContext http, SlackOAuth oauth, Entitlements entitlements, FunnelEvents funnel) =>
        {
            var user = http.RequireUser();
            funnel.Record(user.Id, FunnelEvents.ConnectAttempt, SourceKind.Slack);
            if (!oauth.IsConfigured) return Redirect("/connect?slack_error=unconfigured");

            // Slack は認可のたびに別のワークスペースを選べる (= 接続が実際に増えうる) ので「認可し直し」の免除はしない
            if (!entitlements.CanAddConnection(user.Id, entitlements.GetPlan(user.Id)))
            {
                funnel.Record(user.Id, FunnelEvents.ConnectError, SourceKind.Slack);
                return Redirect("/connect?slack_error=pro");
            }

            var state = PutState(http, SlackOAuth.StateCookie);
            return Redirect(oauth.AuthorizeUrl($"{http.Origin()}/connect/slack/callback", state));
        });

        // アプリ設定の Redirect URLs にこの URL を登録する。保存は手動貼り付けと同じ Connect を通す
        app.MapMethods("/connect/slack/callback", GetHead, async (HttpContext http, SlackOAuth oauth, SlackSource slack, Entitlements entitlements, FunnelEvents funnel, Notify notify) =>
        {
            var user = http.RequireUser();
            if (!StateMatches(http, SlackOAuth.StateCookie)) return Redirect("/connect?slack_error=state");

            var code = Query(http, "code");
            if (string.IsNullOrEmpty(code))
            {
                funnel.Record(user.Id, FunnelEvents.ConnectError, SourceKind.Slack);
                return Redirect("/connect?slack_error=cancelled");
            }

            // 認可画面で 10 分待ってから戻ることもできるので、上限はここでも見る
            if (!entitlements.CanAddConnection(user.Id, entitlements.GetPlan(user.Id)))
            {
                funnel.Record(user.Id, FunnelEvents.ConnectError, SourceKind.Slack);
                return Redirect("/connect?slack_error=pro");
            }

            try
            {
                var token = await oauth.ExchangeCode(code, $"{http.Origin()}/connect/slack/callback");
                await slack.Connect(user.Id, token);
            }
#pragma warning disable CA1031 // 失敗の文言は連携の画面に出す
            catch (Exception e) when (e is not (KitRedirect or KitError))
#pragma warning restore CA1031
            {
                funnel.Record(user.Id, FunnelEvents.ConnectError, SourceKind.Slack);
                notify.ConnectFailure(SourceKind.Slack, user.Email, e.Message);
                return Redirect($"/connect?slack_error={Js.EncodeURIComponent(e.Message)}");
            }

            funnel.Record(user.Id, FunnelEvents.ConnectSuccess, SourceKind.Slack);
            return Redirect("/connect?slack=connected");
        });
    }
}
