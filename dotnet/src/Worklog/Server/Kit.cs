using System.Globalization;
using System.Net;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace Worklog.Server;

/// <summary>
/// SvelteKit の <c>error(status, message)</c> の代わり。投げると <see cref="Kit"/> の中間処理が受け、
/// 文言はそのまま画面 (か JSON の {"message"}) に出す。利用者向けの文言だけを入れる
/// </summary>
public sealed class KitError(int status, string? message = null) : Exception(message ?? $"Error: {status}")
{
    public int Status { get; } = status;
}

/// <summary>SvelteKit の <c>redirect(status, location)</c> の代わり。Location は渡したまま送る</summary>
public sealed class KitRedirect(int status, string location) : Exception(location)
{
    public int Status { get; } = status;
    public string Location { get; } = location;
}

/// <summary>画面の道に付ける目印。この道のエラーは +error.svelte と同じ画面で返す (無い道は fallback の error.html)</summary>
public sealed class PageRoute
{
    public static readonly PageRoute Instance = new();
}

public sealed record KitErrorBody(string Message);

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
[JsonSerializable(typeof(KitErrorBody))]
public sealed partial class KitJson : JsonSerializerContext
{
    /// <summary>JSON.stringify と同じく日本語をそのまま書く</summary>
    public static readonly KitJson Relaxed = new(new JsonSerializerOptions
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
    });
}

/// <summary>Cookie の書き方 (SvelteKit の cookies.set と同じ並び)</summary>
public sealed record CookieOptions
{
    public string Path { get; init; } = "/";
    public bool HttpOnly { get; init; } = true;
    public bool? Secure { get; init; }
    public string SameSite { get; init; } = "Lax";
    public long? MaxAge { get; init; }
    public DateTimeOffset? Expires { get; init; }
}

/// <summary>
/// SvelteKit の周り (hooks.server.ts・respond) の振る舞い: 公開 URL の決め方、Cookie、CSRF、エラーとリダイレクトの返し方
/// </summary>
public static partial class Kit
{
    const string OriginKey = "worklog.origin";

    /// <summary>
    /// エラー画面を描く。UI の段で +error.svelte と同じものに差し替える。
    /// 引数は (http, status, message)。既定は最小の HTML
    /// </summary>
    public static Func<HttpContext, int, string, Task> RenderPageError { get; set; } = (http, status, message) =>
    {
        var title = status == 404 ? "ページが見つかりません" : "エラーが発生しました";
        var html = $"<!doctype html>\n<html lang=\"ja\">\n<head><meta charset=\"utf-8\" /><title>{title} — worklog</title><meta name=\"robots\" content=\"noindex\" /></head>\n<body><p class=\"code mono faint\">{status}</p><h1>{title}</h1><div class=\"note err\"><span>{WebUtility.HtmlEncode(message)}</span></div></body>\n</html>\n";
        return WriteHtml(http, status, html);
    };

    /// <summary>道 (+server.ts) のエラーの画面。SvelteKit の既定の error.html と同じもの</summary>
    public static Task RenderFallbackError(HttpContext http, int status, string message)
    {
        var m = WebUtility.HtmlEncode(message);
        var html = $$$"""
            <!doctype html>
            <html lang="en">
            	<head>
            		<meta charset="utf-8" />
            		<title>{{{m}}}</title>
            		<style>body{--bg:white;--fg:#222;--divider:#ccc;background:var(--bg);color:var(--fg);font-family:system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Oxygen,Ubuntu,Cantarell,'Open Sans','Helvetica Neue',sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0}.error{display:flex;align-items:center;max-width:32rem;margin:0 1rem}.status{font-weight:200;font-size:3rem;line-height:1;position:relative;top:-0.05rem}.message{border-left:1px solid var(--divider);padding:0 0 0 1rem;margin:0 0 0 1rem;min-height:2.5rem;display:flex;align-items:center}.message h1{font-weight:400;font-size:1em;margin:0}@media (prefers-color-scheme:dark){body{--bg:#222;--fg:#ddd;--divider:#666}}</style>
            	</head>
            	<body>
            		<div class="error">
            			<span class="status">{{{status}}}</span>
            			<div class="message">
            				<h1>{{{m}}}</h1>
            			</div>
            		</div>
            	</body>
            </html>

            """;
        return WriteHtml(http, status, html);
    }

    static Task WriteHtml(HttpContext http, int status, string html)
    {
        http.Response.StatusCode = status;
        http.Response.ContentType = "text/html; charset=utf-8";
        return http.Response.WriteAsync(html);
    }

    /// <summary>
    /// 公開 URL のオリジン。adapter-bun と同じく PROTOCOL_HEADER・HOST_HEADER があればそれ、無ければ https と Host ヘッダ
    /// (開発・E2E のビルドは http)
    /// </summary>
    public static string Origin(this HttpContext http)
    {
        if (http.Items[OriginKey] is string cached) return cached;
        var s = http.RequestServices.GetRequiredService<Settings>();
        var proto = (s.ProtocolHeader is { } ph ? FirstValue(http.Request.Headers[ph]) : null) ?? (Settings.Dev ? "http" : "https");
        var host = (s.HostHeader is { } hh ? FirstValue(http.Request.Headers[hh]) : null) ?? http.Request.Host.Value ?? "localhost";
        var origin = $"{proto.ToLowerInvariant()}://{host}";
        http.Items[OriginKey] = origin;
        return origin;
    }

    /// <summary>公開 URL が https か (url.protocol === 'https:')</summary>
    public static bool IsHttps(this HttpContext http) => http.Origin().StartsWith("https:", StringComparison.Ordinal);

    static string? FirstValue(Microsoft.Extensions.Primitives.StringValues v) => v.Count > 0 && !string.IsNullOrEmpty(v[0]) ? v[0] : null;

    /// <summary>
    /// SvelteKit の既定の Secure: localhost の http のときだけ外す。それ以外は付ける
    /// </summary>
    static bool DefaultSecure(HttpContext http)
    {
        var origin = http.Origin();
        return !(origin.StartsWith("http://", StringComparison.Ordinal) && http.Request.Host.Host == "localhost");
    }

    /// <summary>cookies.set。値は encodeURIComponent で書く</summary>
    public static void SetCookie(this HttpContext http, string name, string value, CookieOptions? o = null)
    {
        o ??= new();
        var sb = new StringBuilder($"{name}={Js.EncodeURIComponent(value)}");
        if (o.MaxAge is { } maxAge) sb.Append(CultureInfo.InvariantCulture, $"; Max-Age={maxAge}");
        sb.Append("; Path=").Append(o.Path);
        if (o.Expires is { } exp) sb.Append("; Expires=").Append(exp.UtcDateTime.ToString("R", CultureInfo.InvariantCulture));
        if (o.HttpOnly) sb.Append("; HttpOnly");
        if (o.Secure ?? DefaultSecure(http)) sb.Append("; Secure");
        sb.Append("; SameSite=").Append(o.SameSite);
        http.Response.Headers.Append("Set-Cookie", sb.ToString());
        // 同じ要求の中の GetCookie からも見えるようにする (SvelteKit と同じ)
        Pending(http)[name] = value;
    }

    /// <summary>cookies.delete (空の値と Max-Age=0)</summary>
    public static void DeleteCookie(this HttpContext http, string name, string path = "/")
    {
        http.SetCookie(name, "", new() { Path = path, MaxAge = 0 });
        Pending(http)[name] = null;
    }

    /// <summary>cookies.get。この要求で書いた値があればそれ</summary>
    public static string? GetCookie(this HttpContext http, string name)
    {
        if (http.Items["worklog.cookies"] is Dictionary<string, string?> p && p.TryGetValue(name, out var v)) return string.IsNullOrEmpty(v) ? null : v;
        if (!http.Request.Cookies.TryGetValue(name, out var raw)) return null;
        try { return Uri.UnescapeDataString(raw); }
        catch (UriFormatException) { return raw; }
    }

    static Dictionary<string, string?> Pending(HttpContext http)
    {
        if (http.Items["worklog.cookies"] is not Dictionary<string, string?> p)
            http.Items["worklog.cookies"] = p = new(StringComparer.Ordinal);
        return p;
    }

    /// <summary>
    /// SvelteKit の CSRF: フォームの形の POST/PUT/PATCH/DELETE で Origin が自分と違えば 403
    /// </summary>
    public static bool IsCrossSiteForm(HttpContext http)
    {
        var method = http.Request.Method;
        if (method is not ("POST" or "PUT" or "PATCH" or "DELETE")) return false;
        var type = http.Request.ContentType?.Split(';')[0].Trim().ToLowerInvariant();
        if (type is not ("application/x-www-form-urlencoded" or "multipart/form-data" or "text/plain")) return false;
        return http.Request.Headers.Origin.ToString() != http.Origin();
    }

    /// <summary>Accept から JSON か HTML かを選ぶ (SvelteKit の negotiate をそのまま写したもの。同じ順位なら JSON)</summary>
    public static bool WantsJson(HttpRequest req)
    {
        var accept = req.Headers.Accept.ToString();
        // SvelteKit の handle_fatal_error と同じく、無ければ HTML
        if (accept.Length == 0) accept = "text/html";
        var parts = new List<(string Type, string Subtype, double Q, int I)>();
        var i = 0;
        foreach (var part in accept.Split(','))
        {
            var m = AcceptPart().Match(part);
            if (m.Success)
            {
                var q = m.Groups[3].Success ? JsNumber.Parse(m.Groups[3].Value) : 1;
                parts.Add((m.Groups[1].Value, m.Groups[2].Value, q, i));
            }
            i++;
        }
        // q の高い順、同じなら * の無いほうが先、それも同じなら書かれた順
        parts.Sort((a, b) =>
            a.Q != b.Q ? b.Q.CompareTo(a.Q)
            : (a.Subtype == "*") != (b.Subtype == "*") ? (a.Subtype == "*" ? 1 : -1)
            : (a.Type == "*") != (b.Type == "*") ? (a.Type == "*" ? 1 : -1)
            : a.I.CompareTo(b.I));
        int Priority(string type, string subtype) => parts.FindIndex(p => (p.Type == type || p.Type == "*") && (p.Subtype == subtype || p.Subtype == "*"));
        var json = Priority("application", "json");
        var html = Priority("text", "html");
        return json != -1 && (html == -1 || json <= html);
    }

    [GeneratedRegex("([^/ \t]+)/([^; \t]+)[ \t]*(?:;[ \t]*q=([0-9.]+))?")]
    private static partial Regex AcceptPart();

    /// <summary>エラーを返す。JSON がほしい要求には {"message"}、それ以外は画面</summary>
    public static Task WriteError(HttpContext http, int status, string message)
    {
        if (WantsJson(http.Request))
        {
            http.Response.StatusCode = status;
            http.Response.ContentType = "application/json";
            return http.Response.WriteAsync(JsonSerializer.Serialize(new KitErrorBody(message), KitJson.Relaxed.KitErrorBody));
        }
        var isPage = http.GetEndpoint()?.Metadata.GetMetadata<PageRoute>() is not null;
        return isPage ? RenderPageError(http, status, message) : RenderFallbackError(http, status, message);
    }

    /// <summary>リダイレクト (本文なし)</summary>
    public static void Redirect(HttpContext http, int status, string location)
    {
        http.Response.StatusCode = status;
        http.Response.Headers.Location = location;
    }
}
