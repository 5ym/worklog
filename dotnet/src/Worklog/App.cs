using System.Text.Encodings.Web;
using System.Text.Unicode;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Worklog.Data;
using Worklog.Server;
using Worklog.Server.Pages;
using Worklog.Slices;
using Worklog.Sources;

namespace Worklog;

public sealed record Health(string Status);

// JSON はソース生成で書く (反射を使わない)。名前は今の応答と同じ camelCase
[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
[JsonSerializable(typeof(Health))]
public sealed partial class AppJson : JsonSerializerContext;

/// <summary>アプリを組む。Program.cs とテストが同じものを使う (テストは設定を直に渡す)</summary>
public static partial class App
{
    /// <summary>JSON.stringify と同じく日本語と &lt; &gt; &amp; はそのまま書く</summary>
    public static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
        TypeInfoResolver = AppJson.Default,
    };

    public static WebApplication Build(Settings settings, Action<WebApplicationBuilder>? configure = null)
    {
        var builder = WebApplication.CreateSlimBuilder();
        builder.WebHost.UseUrls($"http://{(settings.Host == "0.0.0.0" ? "*" : settings.Host)}:{settings.Port}");
        // adapter-bun と同じ本文の上限 (BODY_SIZE_LIMIT の既定 512K)。超えたら 413
        builder.WebHost.ConfigureKestrel(o => o.Limits.MaxRequestBodySize = 512 * 1024);
        builder.Logging.AddFilter("Microsoft.AspNetCore", LogLevel.Warning);
        builder.Logging.AddFilter("Microsoft.Hosting", LogLevel.Warning);
        builder.Logging.AddFilter("System.Net.Http.HttpClient", LogLevel.Warning);
        builder.Services.AddSingleton(settings);
        builder.Services.AddSingleton<Db>();
        builder.Services.AddSingleton<Crypto>();
        // 外へ出る HTTP (取得ソース・OAuth・通知)。1 本を持ち続け、接続は 5 分で作り直して DNS の変化を拾う
        builder.Services.AddSingleton(_ => new HttpClient(new SocketsHttpHandler
        {
            PooledConnectionLifetime = TimeSpan.FromMinutes(5),
            AutomaticDecompression = System.Net.DecompressionMethods.All,
        })
        { Timeout = Timeout.InfiniteTimeSpan });
        // 既定の HtmlEncoder は ASCII の外を全部 &#x..; にする。日本語はそのまま出す (< > & " は変わらず逃がす)
        builder.Services.AddSingleton(HtmlEncoder.Create(UnicodeRanges.All));
        builder.Services.AddSingleton<Notify>();
        builder.Services.AddSingleton<Auth>();
        builder.Services.AddSingleton<Account>();
        builder.Services.AddSingleton<Credentials>();
        builder.Services.AddSingleton<UserSettings>();
        builder.Services.AddSingleton<WorkRulesStore>();
        builder.Services.AddSingleton<ApiKeys>();
        builder.Services.AddSingleton<Entitlements>();
        builder.Services.AddSingleton<FunnelEvents>();
        builder.Services.AddSingleton<Feedback>();
        builder.Services.AddSingleton<ReportLog>();
        builder.Services.AddSingleton<Admin>();
        builder.Services.AddSingleton<DigestSender>();
        builder.Services.AddSingleton<Hooks>();
        builder.Services.AddSingleton<GithubOAuth>();
        builder.Services.AddSingleton<GoogleLogin>();
        builder.Services.AddSingleton<GoogleOAuth>();
        builder.Services.AddSingleton<JiraOAuth>();
        builder.Services.AddSingleton<SlackOAuth>();
        builder.Services.AddSingleton<GithubApp>();
        builder.Services.AddSingleton<SlackSource>();
        builder.Services.AddSingleton<GithubSource>();
        builder.Services.AddSingleton<GitlabSource>();
        builder.Services.AddSingleton<BacklogSource>();
        builder.Services.AddSingleton<JiraSource>();
        builder.Services.AddSingleton<OpenProjectSource>();
        builder.Services.AddSingleton<RedmineSource>();
        builder.Services.AddSingleton<PlaneFetcher>();
        builder.Services.AddSingleton<PlaneSource>();
        builder.Services.AddSingleton<GoogleSource>();
        builder.Services.AddSingleton<Worklog.Sources.Connections>();
        builder.Services.AddSingleton<Reports>();
        builder.Services.AddSingleton<ConnectPage>();
        builder.Services.AddSingleton<ReportPage>();
        builder.Services.AddSingleton<NippouPage>();
        builder.Services.AddSingleton<HomePage>();
        builder.Services.AddSingleton<KadouhyouPage>();
        configure?.Invoke(builder);

        var app = builder.Build();
        app.Use(SecurityHeaders);
        app.UseAssets();
        var hooks = app.Services.GetRequiredService<Hooks>();
        app.Use(hooks.Invoke);
        MapHealth(app);
        app.MapServerEndpoints();
        app.MapSourceEndpoints();
        app.MapPages();
        app.Lifetime.ApplicationStarted.Register(() => LogListening(app));
        return app;
    }

    /// <summary>
    /// 待ち受けた URL を 1 行出す。E2E はこの行からポートを読む (PORT=0 で空いているものを使う)
    /// </summary>
    static void LogListening(WebApplication app)
    {
        var addresses = app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()?.Addresses ?? [];
        foreach (var a in addresses)
        {
            var port = new Uri(a.Replace("*", "localhost", StringComparison.Ordinal).Replace("[::]", "localhost", StringComparison.Ordinal)).Port;
            Console.WriteLine($"[worklog] listening on http://localhost:{port}");
        }
    }

    /// <summary>
    /// hooks.server.ts の handle と同じヘッダ。HTML はキャッシュさせない (ヘッダにログイン状態が入るので、ページごとに中身が人で違う)
    /// </summary>
    static Task SecurityHeaders(HttpContext http, RequestDelegate next)
    {
        http.Response.OnStarting(() =>
        {
            var h = http.Response.Headers;
            // 自前では外部のものを読み込まない。画面の script は外のファイルだけなので script-src に unsafe-inline は要らない
            h.ContentSecurityPolicy = "default-src 'self'; img-src 'self' data:; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'self'; object-src 'none'";
            if (h.ContentType.ToString().Contains("text/html", StringComparison.Ordinal)) h.CacheControl = "private, no-store";
            h.XContentTypeOptions = "nosniff";
            h["Referrer-Policy"] = "strict-origin-when-cross-origin";
            h.XFrameOptions = "DENY";
            h["Permissions-Policy"] = "camera=(), microphone=(), geolocation=(), payment=()";
            return Task.CompletedTask;
        });
        return next(http);
    }

    /// <summary>死活 (liveness / readiness)。DB に触れるところまで確かめる。マイグレーションが終わるまでは 503</summary>
    static void MapHealth(WebApplication app)
    {
        app.MapMethods("/healthz", ["GET", "HEAD"], (Db db, ILoggerFactory logs) =>
        {
            try
            {
                using var c = db.Open();
                c.ExecuteScalar<long>("SELECT 1 AS ok");
                return Results.Json(new Health("ok"), AppJson.Default.Health);
            }
#pragma warning disable CA1031 // どんな失敗でも 503 にする
            catch (Exception e)
#pragma warning restore CA1031
            {
                logs.CreateLogger("healthz").LogError(e, "[healthz]");
                return Results.Text("database unavailable", "text/plain; charset=utf-8", statusCode: 503);
            }
        });
        Server.Endpoints.MethodNotAllowed(app, "/healthz", "GET");
    }
}
