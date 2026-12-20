using System.Text.Json;
using System.Text.RegularExpressions;

namespace Worklog.Logic;

/// <summary>ブラウザから届くエラーの報告 (client-error.ts の ClientErrorReport)</summary>
/// <param name="Kind">'render' | 'error' | 'unhandledrejection'</param>
public sealed record ClientErrorReport(string Message, string Path, string Kind, string? Stack = null, string? Ua = null);

/// <summary>ブラウザで起きたエラーの受け取り方 (旧 TS 版の lib/worklog/client-error.ts)。純粋に保つ</summary>
public static partial class ClientError
{
    public const int MaxMessage = 300;
    public const int MaxStack = 2000;
    public const int MaxPath = 200;
    public const int MaxUa = 300;

    static readonly Regex[] Ignored =
    [
        ScriptError(),
        ResizeLoop(),
        Aborted(),
        ExtensionScript(),
        NonError(),
    ];

    [GeneratedRegex(@"^Script error\.?\z", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex ScriptError();

    [GeneratedRegex("ResizeObserver loop", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex ResizeLoop();

    [GeneratedRegex("^(Load failed|Failed to fetch|NetworkError|The operation was aborted|AbortError)", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex Aborted();

    [GeneratedRegex("Java[Ss]cript error: .*(moz|chrome)-extension")]
    private static partial Regex ExtensionScript();

    [GeneratedRegex("^Non-Error promise rejection captured", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex NonError();

    [GeneratedRegex("(chrome|moz|safari-web|ms-browser)-extension://")]
    private static partial Regex ExtensionOrigin();

    // クローラ。人のブラウザではないので、そこで起きたことは利用者の体験ではない
    [GeneratedRegex("AdsBot|Googlebot|Google-InspectionTool|Mediapartners-Google|bingbot|BingPreview|Applebot|DuckDuckBot|YandexBot|Baiduspider|PetalBot|Bytespider|facebookexternalhit|Twitterbot|LinkedInBot|Slackbot|Discordbot|HeadlessChrome|Lighthouse|PTST|GTmetrix|Pingdom|UptimeRobot", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex BotUa();

    /// <summary>JSON の文字列の中の対の無いサロゲート (\\uD800 など) を \\uFFFD に替える</summary>
    public static string ReplaceLoneSurrogates(string json) => LoneSurrogate().Replace(json, "\\uFFFD");

    [GeneratedRegex(@"\\u[dD][89abAB][0-9a-fA-F]{2}(?!\\u[dD][c-fC-F][0-9a-fA-F]{2})|(?<!\\u[dD][89abAB][0-9a-fA-F]{2})\\u[dD][c-fC-F][0-9a-fA-F]{2}")]
    private static partial Regex LoneSurrogate();

    public static bool IsBot(string? ua) => !string.IsNullOrEmpty(ua) && BotUa().IsMatch(ua);

    /// <summary>通知するに値しないエラー (拡張機能・cross-origin・遷移で切れた読み込み・クローラ)</summary>
    public static bool IsNoise(string message, string? stack = null, string? ua = null)
    {
        var m = JsText.Trim(message);
        if (Ignored.Any(re => re.IsMatch(m))) return true;
        if (!string.IsNullOrEmpty(stack) && ExtensionOrigin().IsMatch(stack)) return true;
        return IsBot(ua);
    }

    public static bool IsNoise(ClientErrorReport r) => IsNoise(r.Message, r.Stack, r.Ua);

    /// <summary>送られてきた値を信用せずに整える。null なら受け付けない</summary>
    public static ClientErrorReport? Sanitize(JsonElement input)
    {
        if (input.ValueKind != JsonValueKind.Object) return null;
        string? Str(string name) => input.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;

        var message = Str("message") is { } raw ? JsText.Trim(raw) : "";
        if (message.Length == 0) return null;

        var kind = Str("kind");
        if (kind is not ("render" or "error" or "unhandledrejection")) return null;

        // パスは自サイトの絶対パスだけ。クエリとフラグメントは捨てる
        var rawPath = Str("path") ?? "";
        string path;
        if (rawPath.StartsWith('/'))
        {
            var cut = rawPath.IndexOfAny(['?', '#']);
            path = cut >= 0 ? rawPath[..cut] : rawPath;
            if (path.Length > MaxPath) path = path[..MaxPath];
        }
        else path = "/";

        var stack = Str("stack");
        var ua = Str("ua");
        return new(
            message.Length > MaxMessage ? message[..MaxMessage] : message,
            path,
            kind,
            string.IsNullOrEmpty(stack) ? null : stack.Length > MaxStack ? stack[..MaxStack] : stack,
            string.IsNullOrEmpty(ua) ? null : ua.Length > MaxUa ? ua[..MaxUa] : ua);
    }

    /// <summary>通知の抑制に使う鍵。可変値 (スタック) を混ぜない</summary>
    public static string GroupKey(ClientErrorReport r) => $"{r.Kind}|{r.Path}|{r.Message}";
}
