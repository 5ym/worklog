using System.Globalization;
using System.Text;

namespace Worklog.Logic;

/// <summary>到達率の数字 (digest.ts の FunnelSnapshot)。app_state に JSON で残すので名前は今のまま (camelCase)</summary>
public sealed record FunnelSnapshot(long Users, long Connected, long Generated, long WithEvents, long Runs);

/// <summary>到達率イベントの段別集計。人数はイベント単位の重複なし</summary>
public sealed record ActivityItem(string Event, long Users, IReadOnlyList<ActivityDetail> Details);

public sealed record ActivityDetail(string Detail, long Users);

/// <summary>到達率の定期通知 (旧 TS 版の lib/worklog/digest.ts)。純粋な関数だけ置く</summary>
public static class Digest
{
    /// <summary>送る日。指定時刻を過ぎていればその日、まだなら null</summary>
    public static string? DueDay(long nowSec, TimeZoneInfo tz, int hour = 9)
    {
        var p = Dates.Local(nowSec, tz);
        return int.Parse(p.Time.AsSpan(0, 2), CultureInfo.InvariantCulture) >= hour ? p.Date : null;
    }

    /// <summary>落ちている場所から、次に見る／直す対象を 1 つに絞る (重い順に判定する)</summary>
    public static string Diagnose(FunnelSnapshot f)
    {
        if (f.Users == 0) return "流入がまだ無い。**製品ではなく出し先の問題**なので、作るものは変わらない。";
        if (f.Connected == 0) return "登録はあるが誰も連携していない。**連携の手順が重い。** Slack の罠2つが効いている可能性が高い。";
        if (f.Generated > 0 && f.WithEvents < f.Generated)
            return $"**最優先。** 連携して生成したのに活動が0件だった人が {f.Generated - f.WithEvents} 人いる。宣伝を増やす前に、バッファの倍率と休憩の閾値を見直す。";
        if (f.Generated < f.Connected) return "連携したのに生成まで届いていない人がいる。生成の導線か、待ち時間の見せ方を疑う。";
        if (f.WithEvents > 0) return $"1枚出せている人が {f.WithEvents} 人。ここから先は数字では分からないので、**本人に精度を聞く。**";
        return "連携まで来ている。生成されるのを待つ。";
    }

    static readonly (Func<FunnelSnapshot, long> Get, string Label)[] Labels =
    [
        (f => f.Users, "登録した"),
        (f => f.Connected, "1つ以上連携した"),
        (f => f.Generated, "稼働表を生成した"),
        (f => f.WithEvents, "活動が1件以上あった"),
    ];

    /// <summary>前回との差を添えて整形する</summary>
    public static string FormatDigest(FunnelSnapshot now, FunnelSnapshot? prev)
    {
        var lines = Labels.Select(l =>
        {
            var n = l.Get(now);
            var d = prev is null ? 0 : n - l.Get(prev);
            return $"{l.Label.PadRight(9, '　')} {n.ToString(CultureInfo.InvariantCulture).PadLeft(3)}{(d > 0 ? $" (+{d})" : "")}";
        }).ToList();
        lines.Add($"生成の回数　　　 {now.Runs.ToString(CultureInfo.InvariantCulture).PadLeft(3)}");
        return string.Join('\n', lines);
    }

    static readonly (string Event, string Label)[] ActivityLabels =
    [
        ("connect_view", "連携画面を見た　"),
        ("connect_attempt", "連携を試した　　"),
        ("connect_error", "連携に失敗した　"),
        ("connect_success", "連携できた　　　"),
    ];

    /// <summary>「昨日の動き」の段。ダイジェストの本文に足す。知らないイベントだけなら空</summary>
    public static string FormatActivity(IReadOnlyList<ActivityItem> items)
    {
        if (items.Count == 0) return "";
        var lines = new List<string> { "", "昨日の動き:" };
        foreach (var (ev, label) in ActivityLabels)
        {
            var item = items.FirstOrDefault(i => i.Event == ev);
            if (item is null) continue;
            var breakdown = item.Details.Count > 0 ? $"（{string.Join(" / ", item.Details.Select(d => $"{d.Detail} {d.Users}"))}）" : "";
            lines.Add($"{label} {item.Users.ToString(CultureInfo.InvariantCulture).PadLeft(3)}人{breakdown}");
        }
        return lines.Count > 2 ? string.Join('\n', lines) : "";
    }

    public static bool SameSnapshot(FunnelSnapshot a, FunnelSnapshot? b) => b is not null && a == b;

    /// <summary>JSON.stringify(snapshot) と同じ並びの JSON</summary>
    public static string ToJson(FunnelSnapshot s)
    {
        var sb = new StringBuilder();
        sb.Append(CultureInfo.InvariantCulture, $"{{\"users\":{s.Users},\"connected\":{s.Connected},\"generated\":{s.Generated},\"withEvents\":{s.WithEvents},\"runs\":{s.Runs}}}");
        return sb.ToString();
    }
}
