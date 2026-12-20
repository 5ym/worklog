using System.Text.RegularExpressions;

namespace Worklog.Logic;

/// <summary>
/// 外 (エラー通知など) へ出す文字列から、資格情報らしき値を伏せる (旧 TS 版の lib/worklog/redact.ts)。
/// 通知に秘密が混ざるのは、通知が無いことより悪いので、ここは必ずテストで縛る
/// </summary>
public static partial class Redact
{
    public static string Apply(string input)
    {
        var s = QueryCredential().Replace(input, "$1***");
        s = AuthHeader().Replace(s, "$1 ***");
        s = Slack().Replace(s, "xox***");
        s = Github().Replace(s, "gh***");
        s = Gitlab().Replace(s, "glpat-***");
        s = Stripe().Replace(s, "sk_$1_***");
        s = Webhook().Replace(s, "whsec_***");
        s = Atlassian().Replace(s, "ATATT***");
        return Pem().Replace(s, "***");
    }

    /// <summary>長すぎる本文を切る。通知は読める量に収める</summary>
    public static string Shorten(string s, int max = 900) => s.Length > max ? $"{s[..max]}…" : s;

    /// <summary>メールアドレスを伏せる。誰から来たかは分かる程度に残す</summary>
    public static string MaskEmail(string? email)
    {
        if (string.IsNullOrEmpty(email)) return "(なし)";
        var at = email.LastIndexOf('@');
        if (at <= 0) return "***";
        var local = email[..at];
        var head = local[..Math.Min(2, local.Length - 1)];
        if (head.Length == 0) head = local[..1];
        return $"{head}***{email[at..]}";
    }

    // URL のクエリに乗る資格情報 (Backlog の apiKey など)
    [GeneratedRegex("""([?&](?:apiKey|api_key|token|key|secret|access_token)=)[^&\t\n\v\f\r \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF"']+""", RegexOptions.IgnoreCase | RegexOptions.ECMAScript)]
    private static partial Regex QueryCredential();

    [GeneratedRegex(@"(Bearer|Basic)[\t\n\v\f\r \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]+[A-Za-z0-9._~+/=-]+", RegexOptions.ECMAScript)]
    private static partial Regex AuthHeader();

    [GeneratedRegex("xox[baprs]-[A-Za-z0-9-]+", RegexOptions.ECMAScript)]
    private static partial Regex Slack();

    [GeneratedRegex("gh[pousr]_[A-Za-z0-9]+", RegexOptions.ECMAScript)]
    private static partial Regex Github();

    [GeneratedRegex("glpat-[A-Za-z0-9_-]+", RegexOptions.ECMAScript)]
    private static partial Regex Gitlab();

    [GeneratedRegex("sk_(live|test)_[A-Za-z0-9]+", RegexOptions.ECMAScript)]
    private static partial Regex Stripe();

    [GeneratedRegex("whsec_[A-Za-z0-9]+", RegexOptions.ECMAScript)]
    private static partial Regex Webhook();

    [GeneratedRegex("ATATT[A-Za-z0-9._=-]+", RegexOptions.ECMAScript)]
    private static partial Regex Atlassian();

    // PEM (GitHub App の秘密鍵) は丸ごと落とす
    [GeneratedRegex(@"-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----", RegexOptions.ECMAScript)]
    private static partial Regex Pem();
}
