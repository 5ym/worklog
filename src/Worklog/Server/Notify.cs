using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Worklog.Logic;

namespace Worklog.Server;

public sealed record NotifyField(string Title, string Value);

public sealed record MattermostField(string Title, string Value, [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] bool? Short);

public sealed record MattermostAttachment(
    string Color,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Text,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<MattermostField>? Fields);

public sealed record MattermostPayload(string Text, IReadOnlyList<MattermostAttachment> Attachments);

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
[JsonSerializable(typeof(MattermostPayload))]
public sealed partial class NotifyJson : JsonSerializerContext;

/// <summary>
/// エラーと出来事を Mattermost の incoming webhook へ流す (旧 TS 版の lib/server/notify.ts)。
/// 応答を止めない (投げっぱなし)・秘密を送らない (送る前に伏せる)・溢れさせない (同じ内容は 10 分に 1 回)
/// </summary>
public sealed class Notify(Settings settings, HttpClient http, ILogger<Notify> log)
{
    /// <summary>同じ内容を送り直すまでの間 (秒)</summary>
    const long ThrottleSec = 10 * 60;

    static readonly NotifyJson Json = new(new JsonSerializerOptions
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
    });

    sealed class Seen
    {
        public long At;
        public int Skipped;
    }

    readonly Dictionary<string, Seen> _seen = new(StringComparer.Ordinal);
    readonly Lock _lock = new();

    public bool IsConfigured => settings.MattermostWebhookUrl is not null;

    /// <summary>送るか決める。抑えた件数は次に送るときに添える</summary>
    (bool Send, int Suppressed) Throttle(string key)
    {
        var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        lock (_lock)
        {
            if (_seen.TryGetValue(key, out var prev) && now - prev.At < ThrottleSec)
            {
                prev.Skipped++;
                return (false, 0);
            }
            var suppressed = prev?.Skipped ?? 0;
            _seen[key] = new Seen { At = now };
            return (true, suppressed);
        }
    }

    static IEnumerable<NotifyField> SuppressedField(int n) =>
        n > 0 ? [new("抑制した件数", $"直前の{ThrottleSec / 60}分で {n} 件")] : [];

    /// <summary>例外は「名前: 文言\nスタック」、それ以外は文字列にして伏せる</summary>
    static string Describe(object? error) => error switch
    {
        Exception e => Redact.Apply(Redact.Shorten($"{ErrorName(e)}: {e.Message}\n{ErrorName(e)}: {e.Message}\n{e.StackTrace}")),
        _ => Redact.Apply(Redact.Shorten(error?.ToString() ?? "undefined")),
    };

    /// <summary>JS の error.name に当たるもの (SourceError・TypeError など)</summary>
    static string ErrorName(Exception e) => e switch
    {
        SourceError => "SourceError",
        _ => "Error",
    };

    void Post(MattermostPayload payload, string url)
    {
        var body = JsonSerializer.Serialize(payload, Json.MattermostPayload);
        _ = Task.Run(async () =>
        {
            try
            {
                using var content = new StringContent(body, Encoding.UTF8, "application/json");
                using var res = await http.PostAsync(url, content);
            }
#pragma warning disable CA1031 // 通知の失敗で本体を巻き込まない。送り直しもしない
            catch (Exception e)
#pragma warning restore CA1031
            {
                log.LogError(e, "[notify] Mattermost への送信に失敗しました");
            }
        });
    }

    /// <summary>エラー以外の出来事 (新規登録など)。throttleKey を渡したときだけ抑える</summary>
    public void Event(string title, IEnumerable<NotifyField> fields, string? body = null, string? emoji = null, string? color = null, string? throttleKey = null)
    {
        if (settings.MattermostWebhookUrl is not { } url) return;
        var extra = Enumerable.Empty<NotifyField>();
        if (throttleKey is not null)
        {
            var (send, suppressed) = Throttle($"{title}|{throttleKey}");
            if (!send) return;
            extra = SuppressedField(suppressed);
        }
        Post(new(
            $"{emoji ?? ":tada:"} worklog: {title}",
            [new(
                color ?? "#16a34a",
                // 利用者が書いた文章は本文に置く。フィールドは 2 列に並ぶので長い文は読めない
                body is null ? null : "```\n" + Redact.Apply(Redact.Shorten(body)) + "\n```",
                [.. fields.Concat(extra).Select(f => new MattermostField(f.Title, Redact.Apply(f.Value), true))])]),
            url);
    }

    /// <summary>到達率のダイジェスト。抑えない (呼ぶ側が「動きの無い日は送らない」を受け持つ)</summary>
    public void DigestReport(string day, string body, string action)
    {
        if (settings.MattermostWebhookUrl is not { } url) return;
        Post(new($":bar_chart: worklog: 到達率 ({day})", [new("#2563eb", "```\n" + body + "\n```\n" + action, null)]), url);
    }

    /// <summary>エラーを知らせる。title は抑制の鍵にもなるので可変値を混ぜない</summary>
    public void Error(string title, object? error, string? detail = null)
    {
        if (settings.MattermostWebhookUrl is not { } url) return;
        var body = Describe(error);
        var (send, suppressed) = Throttle($"{title}|{Js.Slice(body, 200)}");
        if (!send) return;
        var fields = new List<MattermostField>();
        // エラーのフィールドは short を付けない (今の通知と同じ形)
        if (detail is not null) fields.Add(new("対象", Redact.Apply(detail), null));
        fields.AddRange(SuppressedField(suppressed).Select(f => new MattermostField(f.Title, f.Value, null)));
        Post(new($":rotating_light: worklog: {title}", [new("#dc2626", "```\n" + body + "\n```", fields)]), url);
    }

    /// <summary>連携に失敗したことを知らせる (同じ人の同じ失敗は抑える)</summary>
    public void ConnectFailure(string kind, string? email, string message) =>
        Event("連携に失敗", [new("ソース", kind), new("本人", Redact.MaskEmail(email))], body: message, emoji: ":electric_plug:", color: "#ea580c",
            throttleKey: $"{kind}|{email ?? ""}|{Js.Slice(message, 120)}");
}
