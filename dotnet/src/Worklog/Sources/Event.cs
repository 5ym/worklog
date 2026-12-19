using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Worklog.Server;

namespace Worklog.Sources;

/// <summary>
/// 稼働イベント (sources/event.ts)。取るのは自分が書いた「作業の見出し」だけで、会話の本文は取らない
/// </summary>
/// <param name="Ts">epoch 秒</param>
/// <param name="Label">細かいほうの見出し (コミットメッセージ・チケット件名など)</param>
/// <param name="Group">粗いほうの見出し = 案件の単位 (リポジトリ・プロジェクト・チャンネル)</param>
public sealed record SourceEvent(double Ts, string? Label = null, string? Group = null);

/// <summary>見出しの整え方と並べ方 (event.ts)</summary>
public static class Ev
{
    /// <summary>見出しは 1 行だけ・長すぎるものは切る (表に並べるので)</summary>
    public const int MaxLabelLength = 80;

    public static string? CleanLabel(string? raw)
    {
        if (raw is null) return null;
        var line = JsTrim(raw.Split('\n')[0]);
        if (line.Length == 0) return null;
        return line.Length > MaxLabelLength ? $"{line[..MaxLabelLength]}…" : line;
    }

    /// <summary>JSON の値が文字列のときだけ見出しにする (typeof raw !== 'string' は捨てる)</summary>
    public static string? CleanLabel(JsonNode? raw) => CleanLabel(J.Str(raw));

    /// <summary>String.prototype.trim と同じく、JS の空白 (全角空白を含む) を両端から落とす</summary>
    public static string JsTrim(string s) => s.Trim();

    /// <summary>時刻順。同じ時刻は元の並びのまま (Array.prototype.sort は安定)</summary>
    public static List<SourceEvent> SortByTs(IEnumerable<SourceEvent> events) => [.. events.OrderBy(e => e.Ts)];

    /// <summary>[a, b].filter(Boolean).join(sep)</summary>
    public static string JoinTruthy(string sep, params string?[] parts) => string.Join(sep, parts.Where(p => !string.IsNullOrEmpty(p)));
}

/// <summary>JsonNode を JS の値のように読む (取得ソースの応答は形が揃わないので型を当てずに読む)</summary>
public static class J
{
    /// <summary>a?.b?.c。途中が object でなければ null (配列や文字列に名前で触っても投げない)</summary>
    public static JsonNode? Get(JsonNode? n, params string[] path)
    {
        foreach (var key in path)
        {
            if (n is not JsonObject o) return null;
            n = o[key];
        }
        return n;
    }

    /// <summary>meta などのオブジェクトを書いた順に作る。null の値は書かない (JSON.stringify が undefined を落とすのと同じ)</summary>
    public static JsonObject Obj(params (string Key, JsonNode? Value)[] props)
    {
        var o = new JsonObject();
        foreach (var (k, v) in props) if (v is not null) o[k] = v;
        return o;
    }

    /// <summary>文字列のときだけ</summary>
    public static string? Str(JsonNode? n) => n is JsonValue v && v.GetValueKind() == JsonValueKind.String ? v.GetValue<string>() : null;

    /// <summary>数のときだけ (typeof x === 'number')</summary>
    public static double? Num(JsonNode? n) => n is JsonValue v && v.GetValueKind() == JsonValueKind.Number ? v.GetValue<double>() : null;

    /// <summary>true のときだけ true (x === true)</summary>
    public static bool IsTrue(JsonNode? n) => n is JsonValue v && v.GetValueKind() == JsonValueKind.True;

    /// <summary>false のときだけ true (x === false)</summary>
    public static bool IsFalse(JsonNode? n) => n is JsonValue v && v.GetValueKind() == JsonValueKind.False;

    /// <summary>JS で真になる値か (Boolean(x))</summary>
    public static bool Truthy(JsonNode? n) => n switch
    {
        null => false,
        JsonValue v => v.GetValueKind() switch
        {
            JsonValueKind.String => v.GetValue<string>().Length > 0,
            JsonValueKind.Number => v.GetValue<double>() is var d && d != 0 && !double.IsNaN(d),
            JsonValueKind.True => true,
            _ => false,
        },
        _ => true,
    };

    /// <summary>配列のときだけ。無ければ空 (x ?? [])</summary>
    public static IList<JsonNode?> Arr(JsonNode? n) => n as JsonArray ?? (IList<JsonNode?>)[];

    /// <summary>Number(x)。文字列は JS の数の読み方、無ければ NaN</summary>
    public static double ToNumber(JsonNode? n) => n switch
    {
        null => double.NaN,
        JsonValue v => v.GetValueKind() switch
        {
            JsonValueKind.String => JsNumber.Parse(v.GetValue<string>()),
            JsonValueKind.Number => v.GetValue<double>(),
            JsonValueKind.True => 1,
            JsonValueKind.False => 0,
            _ => double.NaN,
        },
        _ => double.NaN,
    };

    /// <summary>String(x)。数は JS と同じ書き方 (整数は小数点を付けない)</summary>
    public static string ToStr(JsonNode? n) => n switch
    {
        null => "undefined",
        JsonValue v when v.GetValueKind() == JsonValueKind.String => v.GetValue<string>(),
        JsonValue v when v.GetValueKind() == JsonValueKind.Number => NumStr(v.GetValue<double>()),
        JsonValue v when v.GetValueKind() == JsonValueKind.True => "true",
        JsonValue v when v.GetValueKind() == JsonValueKind.False => "false",
        JsonValue => "null",
        _ => n.ToJsonString(),
    };

    /// <summary>数を JS の String(n) と同じに (よく出る整数だけ厳密に合わせる)</summary>
    public static string NumStr(double d) =>
        d == Math.Floor(d) && Math.Abs(d) < 1e21 ? ((decimal)d).ToString(CultureInfo.InvariantCulture) : d.ToString("R", CultureInfo.InvariantCulture);

    /// <summary>文字列の配列 (meta の projects など)。文字列でない要素は落とす</summary>
    public static List<string> Strings(JsonNode? n) => [.. Arr(n).Select(Str).OfType<string>()];

    /// <summary>JSON.stringify と同じ書き方 (日本語や記号をそのまま書く)</summary>
    public static string Stringify(JsonNode node) => node.ToJsonString(Credentials.MetaJson);

    /// <summary>文字列の配列を JsonArray に</summary>
    public static JsonArray StrArray(IEnumerable<string> items) => [.. items.Select(s => (JsonNode?)JsonValue.Create(s))];

    /// <summary>応答の本文を読む (res.json())</summary>
    public static async Task<JsonNode?> Read(HttpResponseMessage res, CancellationToken ct = default) =>
        JsonNode.Parse(await res.Content.ReadAsStringAsync(ct));
}

/// <summary>取得ソースへの要求を作る (FetchWithRetry は送るたびに作り直すので、作る関数で渡す)</summary>
public static class Req
{
    public static HttpRequestMessage Make(HttpMethod method, string url, HttpContent? content, params (string Name, string Value)[] headers)
    {
        var req = new HttpRequestMessage(method, url) { Content = content };
        foreach (var (name, value) in headers) req.Headers.TryAddWithoutValidation(name, value);
        return req;
    }

    public static HttpRequestMessage Get(string url, params (string Name, string Value)[] headers) => Make(HttpMethod.Get, url, null, headers);

    /// <summary>Basic 認証の値 (Buffer.from(s).toString('base64'))</summary>
    public static string Basic(string userPass) => $"Basic {Convert.ToBase64String(System.Text.Encoding.UTF8.GetBytes(userPass))}";
}

/// <summary>Date.parse の代わり。取得ソースが返す ISO 8601 の時刻を epoch ミリ秒に (読めなければ NaN)</summary>
public static partial class JsDate
{
    public static double Parse(string? s)
    {
        if (s is null) return double.NaN;
        var m = Iso().Match(s);
        if (!m.Success) return double.NaN;
        int I(int g) => int.Parse(m.Groups[g].Value, CultureInfo.InvariantCulture);
        try
        {
            var y = I(1);
            var mo = m.Groups[2].Success ? I(2) : 1;
            var d = m.Groups[3].Success ? I(3) : 1;
            var h = m.Groups[4].Success ? I(4) : 0;
            var mi = m.Groups[5].Success ? I(5) : 0;
            var sec = m.Groups[6].Success ? I(6) : 0;
            // 小数は 3 桁 (ミリ秒) まで。それより細かい桁は切り捨てる (V8 と同じ)
            var frac = m.Groups[7].Success ? m.Groups[7].Value : "";
            var msPart = frac.Length == 0 ? 0 : int.Parse(frac.PadRight(3, '0')[..3], CultureInfo.InvariantCulture);
            if (h == 24 && (mi != 0 || sec != 0 || msPart != 0)) return double.NaN;
            var offsetMin = 0;
            if (m.Groups[8].Success && m.Groups[8].Value != "Z" && m.Groups[8].Value != "z")
            {
                var o = m.Groups[8].Value.Replace(":", "", StringComparison.Ordinal);
                var sign = o[0] == '-' ? -1 : 1;
                offsetMin = sign * (int.Parse(o[1..3], CultureInfo.InvariantCulture) * 60 + int.Parse(o[3..5], CultureInfo.InvariantCulture));
            }
            var dt = new DateTime(y, mo, d, h == 24 ? 0 : h, mi, sec, msPart, DateTimeKind.Utc);
            if (h == 24) dt = dt.AddDays(1);
            return new DateTimeOffset(dt).ToUnixTimeMilliseconds() - offsetMin * 60_000.0;
        }
        catch (ArgumentOutOfRangeException)
        {
            return double.NaN;
        }
    }

    public static double Parse(JsonNode? n) => Parse(J.Str(n));

    /// <summary>Math.floor(ms / 1000)</summary>
    public static double Sec(double ms) => Math.Floor(ms / 1000);

    /// <summary>今の epoch ミリ秒 (Date.now())</summary>
    public static double Now() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

    // 日付だけ・時刻つき・オフセットつき。時刻つきでオフセットの無いものは UTC として読む (本番は UTC で動く)
    [GeneratedRegex(@"^([0-9]{4})(?:-([0-9]{2})(?:-([0-9]{2}))?)?(?:[T ]([0-9]{2}):([0-9]{2})(?::([0-9]{2})(?:[.,]([0-9]+))?)?)?\s*(Z|z|[+-][0-9]{2}:?[0-9]{2})?\z")]
    private static partial Regex Iso();
}
