using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace Worklog.Logic;

/// <summary>
/// 稼働表を外 (cron・GitHub Actions) から取るための API キー (旧 TS 版の lib/worklog/api-key.ts)。
/// 形式は <c>wl_</c> + 32 バイトの乱数を base64url にした 43 文字。保存は Server/ApiKeys
/// </summary>
public static partial class ApiKey
{
    public const string Prefix = "wl_";
    const int RandomBytes = 32;
    const int ShownLength = 10;

    public static string New() => Prefix + Base64Url(RandomNumberGenerator.GetBytes(RandomBytes));

    /// <summary>保存用の SHA-256 (hex)。キーは 256 ビットの乱数なので遅いハッシュにする理由がない</summary>
    public static string Hash(string key) => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(key)));

    /// <summary>画面に出す先頭部分。これだけでは何もできないので保存してよい</summary>
    public static string KeyPrefix(string key) => key.Length > ShownLength ? key[..ShownLength] : key;

    /// <summary>形が API キーか。DB を引く前に落とす</summary>
    public static bool LooksLikeApiKey(string value) => Shape().IsMatch(value);

    /// <summary><c>Authorization: Bearer &lt;key&gt;</c> からキーを取り出す。形が違えば null</summary>
    public static string? Bearer(string? authorization)
    {
        if (string.IsNullOrEmpty(authorization)) return null;
        var m = BearerPattern().Match(authorization);
        if (!m.Success) return null;
        var key = m.Groups[1].Value;
        return LooksLikeApiKey(key) ? key : null;
    }

    public static string Base64Url(ReadOnlySpan<byte> bytes) =>
        Convert.ToBase64String(bytes).Replace('+', '-').Replace('/', '_').TrimEnd('=');

    [GeneratedRegex(@"^wl_[A-Za-z0-9_-]{43}\z")]
    private static partial Regex Shape();

    [GeneratedRegex(@"^Bearer\s+(\S+)\s*\z", RegexOptions.IgnoreCase)]
    private static partial Regex BearerPattern();
}
