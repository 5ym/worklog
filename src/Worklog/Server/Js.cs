using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace Worklog.Server;

/// <summary>JS の Number(string) と同じ読み方 (空は 0、読めなければ NaN)。入力の検証を今と揃えるため</summary>
public static partial class JsNumber
{
    public static double Parse(string? s)
    {
        if (s is null) return 0;
        var t = Logic.JsText.Trim(s);
        if (t.Length == 0) return 0;
        switch (t)
        {
            case "Infinity" or "+Infinity": return double.PositiveInfinity;
            case "-Infinity": return double.NegativeInfinity;
        }
        if (t.Length > 2 && t[0] == '0' && t[1] is 'x' or 'X' or 'o' or 'O' or 'b' or 'B')
        {
            var radix = t[1] is 'x' or 'X' ? 16 : t[1] is 'o' or 'O' ? 8 : 2;
            double v = 0;
            foreach (var ch in t.AsSpan(2))
            {
                var d = char.IsAsciiDigit(ch) ? ch - '0' : char.IsAsciiLetter(ch) ? char.ToLowerInvariant(ch) - 'a' + 10 : 99;
                if (d >= radix) return double.NaN;
                v = v * radix + d;
            }
            return v;
        }
        if (!Decimal().IsMatch(t)) return double.NaN;
        return double.Parse(t, NumberStyles.Float, CultureInfo.InvariantCulture);
    }

    public static bool IsFinite(double n) => double.IsFinite(n);

    [GeneratedRegex(@"^[+-]?([0-9]+\.?[0-9]*|\.[0-9]+)([eE][+-]?[0-9]+)?\z")]
    private static partial Regex Decimal();
}

/// <summary>JS と同じ振る舞いの小さな道具</summary>
public static class Js
{
    /// <summary>s.slice(0, n)</summary>
    public static string Slice(string s, int n) => s.Length > n ? s[..n] : s;

    /// <summary>encodeURIComponent</summary>
    public static string EncodeURIComponent(string s) => Encode(s, static c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_' or '.' or '!' or '~' or '*' or '\'' or '(' or ')', spaceAsPlus: false);

    /// <summary>URLSearchParams の toString (application/x-www-form-urlencoded。空白は +)</summary>
    public static string FormEncode(IEnumerable<KeyValuePair<string, string>> pairs) =>
        string.Join('&', pairs.Select(p => $"{FormComponent(p.Key)}={FormComponent(p.Value)}"));

    /// <summary>URLSearchParams の読み方 (+ は空白、壊れた % はそのまま、UTF-8 で読めないバイトは U+FFFD)</summary>
    public static List<KeyValuePair<string, string>> FormDecode(string query)
    {
        List<KeyValuePair<string, string>> pairs = [];
        foreach (var part in query.TrimStart('?').Split('&'))
        {
            if (part.Length == 0) continue;
            var eq = part.IndexOf('=');
            pairs.Add(new(FormDecodeComponent(eq < 0 ? part : part[..eq]), eq < 0 ? "" : FormDecodeComponent(part[(eq + 1)..])));
        }
        return pairs;
    }

    static string FormDecodeComponent(string s)
    {
        var bytes = new List<byte>(s.Length);
        Span<byte> buf = stackalloc byte[4];
        for (var i = 0; i < s.Length; i++)
        {
            var c = s[i];
            if (c == '+') { bytes.Add((byte)' '); continue; }
            if (c == '%' && i + 2 < s.Length && char.IsAsciiHexDigit(s[i + 1]) && char.IsAsciiHexDigit(s[i + 2]))
            {
                bytes.Add(byte.Parse(s.AsSpan(i + 1, 2), NumberStyles.HexNumber, CultureInfo.InvariantCulture));
                i += 2;
                continue;
            }
            var rune = char.IsHighSurrogate(c) && i + 1 < s.Length && char.IsLowSurrogate(s[i + 1]) ? new Rune(c, s[++i]) : char.IsSurrogate(c) ? Rune.ReplacementChar : new Rune(c);
            var n = rune.EncodeToUtf8(buf);
            for (var j = 0; j < n; j++) bytes.Add(buf[j]);
        }
        return Encoding.UTF8.GetString([.. bytes]);
    }

    static string FormComponent(string s) => Encode(s, static c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_' or '.' or '*', spaceAsPlus: true);

    static string Encode(string s, Func<char, bool> safe, bool spaceAsPlus)
    {
        var sb = new StringBuilder(s.Length);
        Span<byte> buf = stackalloc byte[4];
        for (var i = 0; i < s.Length; i++)
        {
            var c = s[i];
            if (safe(c)) { sb.Append(c); continue; }
            if (c == ' ' && spaceAsPlus) { sb.Append('+'); continue; }
            int cp;
            if (char.IsHighSurrogate(c) && i + 1 < s.Length && char.IsLowSurrogate(s[i + 1])) cp = char.ConvertToUtf32(c, s[++i]);
            else if (char.IsSurrogate(c)) cp = 0xFFFD; // 対の無いサロゲート: URLSearchParams は U+FFFD にする。encodeURIComponent は URIError だが、渡すのは自前で作った値だけなので同じ扱いにしている
            else cp = c;
            var n = new Rune(cp).EncodeToUtf8(buf);
            for (var j = 0; j < n; j++) sb.Append(CultureInfo.InvariantCulture, $"%{buf[j]:X2}");
        }
        return sb.ToString();
    }
}
