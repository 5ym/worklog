using System.Globalization;
using System.Text;

namespace Worklog.Server;

/// <summary>
/// 画面から受け取った戻り先 (next) を、このサイトの中の道に限って返す (旧 TS 版の lib/server/local-path.ts)。外を指すなら null。
/// <c>//evil.example</c> や <c>/\evil.example</c> はブラウザが別のホストとして読むので弾く (開いたリダイレクト)。
/// WHATWG URL と同じく、タブと改行を捨ててから読み、. と .. を畳み、使えない字は %XX にする
/// </summary>
public static class LocalPath
{
    public static string? Of(string? next)
    {
        if (string.IsNullOrEmpty(next) || !next.StartsWith('/') || next.StartsWith("//", StringComparison.Ordinal) || next.Contains('\\')) return null;
        // URL の解析はタブ・改行を捨て、末尾の制御文字と空白を落とす
        var s = new string([.. next.Where(c => c is not ('\t' or '\n' or '\r'))]).TrimEnd(TrailingTrim);
        if (s.StartsWith("//", StringComparison.Ordinal)) return null;

        var hashAt = s.IndexOf('#');
        var hash = hashAt >= 0 ? s[(hashAt + 1)..] : null;
        if (hashAt >= 0) s = s[..hashAt];
        var queryAt = s.IndexOf('?');
        var query = queryAt >= 0 ? s[(queryAt + 1)..] : null;
        var path = queryAt >= 0 ? s[..queryAt] : s;

        var result = new StringBuilder(Normalize(path));
        if (query is { Length: > 0 }) result.Append('?').Append(Escape(query, static c => c is ' ' or '"' or '#' or '<' or '>' or '\''));
        if (hash is { Length: > 0 }) result.Append('#').Append(Escape(hash, static c => c is ' ' or '"' or '<' or '>' or '`'));
        return result.ToString();
    }

    static readonly char[] TrailingTrim = [.. Enumerable.Range(0, 0x21).Select(i => (char)i)];

    /// <summary>パスの . と .. を畳み、パスに使えない字を %XX にする</summary>
    static string Normalize(string path)
    {
        var segments = path[1..].Split('/');
        var output = new List<string>();
        for (var i = 0; i < segments.Length; i++)
        {
            var seg = segments[i];
            var last = i == segments.Length - 1;
            var lower = seg.ToLowerInvariant();
            if (lower is ".." or ".%2e" or "%2e." or "%2e%2e")
            {
                if (output.Count > 0) output.RemoveAt(output.Count - 1);
                if (last) output.Add("");
            }
            else if (lower is "." or "%2e")
            {
                if (last) output.Add("");
            }
            else output.Add(Escape(seg, static c => c is ' ' or '"' or '#' or '<' or '>' or '?' or '`' or '{' or '}'));
        }
        return "/" + string.Join('/', output);
    }

    static string Escape(string s, Func<char, bool> unsafeAscii)
    {
        var sb = new StringBuilder(s.Length);
        Span<byte> buf = stackalloc byte[4];
        for (var i = 0; i < s.Length; i++)
        {
            var c = s[i];
            if (c > 0x20 && c < 0x7F && !unsafeAscii(c)) { sb.Append(c); continue; }
            int cp = char.IsHighSurrogate(c) && i + 1 < s.Length && char.IsLowSurrogate(s[i + 1]) ? char.ConvertToUtf32(c, s[++i]) : char.IsSurrogate(c) ? 0xFFFD : c;
            var n = new Rune(cp).EncodeToUtf8(buf);
            for (var j = 0; j < n; j++) sb.Append(CultureInfo.InvariantCulture, $"%{buf[j]:X2}");
        }
        return sb.ToString();
    }
}
