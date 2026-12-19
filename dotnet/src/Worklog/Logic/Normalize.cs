using System.Text;
using System.Text.RegularExpressions;

namespace Worklog.Logic;

/// <summary>利用者の入力の正規化 (normalize.ts)。壊れても静かに違う URL を叩くだけなので、テストで固定しておく</summary>
public static partial class Normalize
{
    /// <summary>"example" / "example.backlog.com" / "https://example.backlog.jp/" をホスト名にする</summary>
    public static string BacklogSpace(string raw)
    {
        var space = TrailingSlashes().Replace(Scheme().Replace(JsText.Trim(raw), "", 1), "");
        if (space.Length == 0) return "";
        return space.Contains('.', StringComparison.Ordinal) ? space : $"{space}.backlog.com";
    }

    /// <summary>末尾の / を落とし、スキームが無ければ https:// を補う</summary>
    public static string BaseUrl(string raw)
    {
        var trimmed = TrailingSlashes().Replace(JsText.Trim(raw), "");
        if (trimmed.Length == 0) return "";
        return Scheme().IsMatch(trimmed) ? trimmed : $"https://{trimmed}";
    }

    /// <summary>カンマ区切りを配列に。空の要素は落とす</summary>
    public static List<string> SplitList(string raw) => [.. raw.Split(',').Select(s => JsText.Trim(s)).Where(s => s.Length > 0)];

    /// <summary>Plane の画面のパスで、ワークスペースの slug ではない先頭</summary>
    static readonly HashSet<string> PlaneNonWorkspacePaths = new(["api", "god-mode", "profile", "accounts", "invitations"], StringComparer.Ordinal);

    /// <summary>
    /// Plane のインスタンス URL とワークスペースの slug。slug が空なら画面の URL のパスの先頭から拾う。
    /// ベース URL はオリジンだけにし、Plane Cloud は画面 (app.plane.so) から API (api.plane.so) に付け替える
    /// </summary>
    public static (string BaseUrl, string Workspace) PlaneInput(string rawUrl, string rawWorkspace)
    {
        var b = BaseUrl(rawUrl);
        var workspace = EdgeSlashes().Replace(JsText.Trim(rawWorkspace), "").ToLowerInvariant();
        if (b.Length == 0) return ("", workspace);
        if (!Uri.TryCreate(b, UriKind.Absolute, out var url) || url.Scheme is not ("http" or "https") || url.Host.Length == 0 || url.Authority.Contains(' ', StringComparison.Ordinal))
            return ("", workspace);

        var first = url.AbsolutePath.Split('/', StringSplitOptions.RemoveEmptyEntries).FirstOrDefault();
        if (workspace.Length == 0 && first is not null && !PlaneNonWorkspacePaths.Contains(first))
            // 壊れたパーセントエンコードは生のまま (slug の誤りとして画面に出る)
            workspace = (DecodeUriComponent(first) ?? first).ToLowerInvariant();

        // origin は国際化ドメインを punycode で書く (WHATWG URL と同じ)
        var host = url.IdnHost == "app.plane.so" ? "api.plane.so" : url.IdnHost;
        var origin = url.IsDefaultPort ? $"{url.Scheme}://{host}" : $"{url.Scheme}://{host}:{url.Port}";
        return (origin, workspace);
    }

    /// <summary>JS の decodeURIComponent と同じく、壊れた % や UTF-8 でない並びは失敗 (null)</summary>
    static string? DecodeUriComponent(string s)
    {
        var bytes = new List<byte>();
        for (var i = 0; i < s.Length; i++)
        {
            if (s[i] != '%')
            {
                bytes.AddRange(Encoding.UTF8.GetBytes(s[i].ToString()));
                continue;
            }
            if (i + 2 >= s.Length || !Uri.IsHexDigit(s[i + 1]) || !Uri.IsHexDigit(s[i + 2])) return null;
            bytes.Add(Convert.ToByte(s.Substring(i + 1, 2), 16));
            i += 2;
        }
        try
        {
            return new UTF8Encoding(false, true).GetString([.. bytes]);
        }
        catch (DecoderFallbackException)
        {
            return null;
        }
    }

    [GeneratedRegex("^https?://")]
    private static partial Regex Scheme();

    [GeneratedRegex("/+$")]
    private static partial Regex TrailingSlashes();

    [GeneratedRegex("^/+|/+$")]
    private static partial Regex EdgeSlashes();
}
