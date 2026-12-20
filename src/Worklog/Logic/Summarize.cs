namespace Worklog.Logic;

/// <summary>活動イベント。どのソース由来かでバッファの重みが変わる</summary>
/// <param name="Ts">epoch 秒</param>
/// <param name="Kind">ソースの種別 (<see cref="SourceKind"/>)</param>
/// <param name="Label">細かいほうの見出し (コミットメッセージ・チケット件名)</param>
/// <param name="Group">粗いほうの見出し = 案件の単位 (リポジトリ・プロジェクト・チャンネル)</param>
public sealed record ActivityEvent(double Ts, string Kind, string? Label = null, string? Group = null);

/// <summary>作業の材料の粒度。Project は案件単位 (既定)、Detail は見出しを 1 件ずつ</summary>
public enum NoteLevel
{
    Project,
    Detail,
}

/// <summary>作業の材料。同じ案件・同じ見出しはまとめて件数で持つ</summary>
public sealed record DayNote(string Name, int Count, string Kind);

public sealed record BreakPeriod(string From, string To);

/// <summary>1 稼働日の集計</summary>
/// <param name="Date">YYYY-MM-DD</param>
/// <param name="Start">H:MM (最初のセッションの開始)</param>
/// <param name="End">H:MM (最後のセッションの終了。24 時を超えたら 25:30 のように)</param>
/// <param name="WorkMin">実働 = 終了 - 開始 - 休憩</param>
/// <param name="Count">活動イベントの数</param>
/// <param name="Notes">その日の作業の材料 (多い順)</param>
/// <param name="NotesOmitted">上限で切った見出しの種類の数</param>
public sealed record DaySummary(
    string Date,
    string Start,
    string End,
    IReadOnlyList<BreakPeriod> Breaks,
    int BreakMin,
    int WorkMin,
    int Count,
    int Sessions,
    IReadOnlyList<DayNote> Notes,
    int NotesOmitted);

public sealed record SummarizeOptions(string Tz, string Month, int BreakMinutes, int PerMsgMinutes)
{
    /// <summary>稼働日の始まり (0 時からの分)</summary>
    public int DayStartMinutes { get; init; } = Dates.DefaultDayStartMinutes;
    public NoteLevel NoteLevel { get; init; } = NoteLevel.Project;
    /// <summary>1 日に並べる作業の材料の上限</summary>
    public int MaxNotes { get; init; } = Summary.MaxNotesPerDay;
}

/// <summary>
/// 日ごとの集計 (summarize.ts、セッション方式)。各イベントに前後のバッファを与え、
/// バッファ込みで breakMinutes 以上空いたら休憩として区切る
/// </summary>
public static class Summary
{
    /// <summary>1 日に並べる見出しの上限</summary>
    public const int MaxNotesPerDay = 8;

    /// <summary>
    /// ソースごとのバッファの重み (perMsgMinutes の倍率)。コミットは作業の区切りに打つので手前を長く、
    /// 後ろは「続いていたなら次のイベントが出る」ので全ソース短く
    /// </summary>
    public static readonly IReadOnlyDictionary<string, (double Before, double After)> SourceBuffer = new Dictionary<string, (double, double)>
    {
        [SourceKind.Slack] = (0.25, 0.25),
        [SourceKind.Github] = (3, 0.25),
        [SourceKind.Gitlab] = (2, 0.25),
        [SourceKind.Backlog] = (1, 0.25),
        [SourceKind.Jira] = (1, 0.25),
        [SourceKind.OpenProject] = (1, 0.25),
        [SourceKind.Redmine] = (1, 0.25),
        [SourceKind.Plane] = (1, 0.25),
        [SourceKind.Google] = (1, 0.25),
    };

    sealed class Session(ActivityEvent first)
    {
        public ActivityEvent First { get; } = first;
        public ActivityEvent Last { get; set; } = first;
    }

    public static List<DaySummary> Summarize(IEnumerable<ActivityEvent> events, SummarizeOptions opts)
    {
        var tz = Dates.Zone(opts.Tz);
        double breakThresholdSec = opts.BreakMinutes * 60;
        var dayStart = opts.DayStartMinutes;
        double Before(ActivityEvent e) => SourceBuffer[e.Kind].Before * opts.PerMsgMinutes * 60;
        double After(ActivityEvent e) => SourceBuffer[e.Kind].After * opts.PerMsgMinutes * 60;

        // 稼働日ごとにまとめる。暦日ではないので、深夜の活動は前日に入る
        var byDay = new Dictionary<string, List<ActivityEvent>>(StringComparer.Ordinal);
        foreach (var e in events)
        {
            var date = Dates.WorkDate(e.Ts, tz, dayStart);
            if (!date.StartsWith(opts.Month, StringComparison.Ordinal)) continue;
            if (!byDay.TryGetValue(date, out var l)) byDay[date] = l = [];
            l.Add(e);
        }

        var summaries = new List<DaySummary>();
        foreach (var (date, unsorted) in byDay.OrderBy(kv => kv.Key, StringComparer.Ordinal))
        {
            var list = unsorted.OrderBy(e => e.Ts).ToList();

            // バッファ込みで閾値以上の空白があればセッションを分ける
            var sessions = new List<Session>();
            var cur = new Session(list[0]);
            for (var i = 1; i < list.Count; i++)
            {
                var gap = list[i].Ts - Before(list[i]) - (cur.Last.Ts + After(cur.Last));
                if (gap >= breakThresholdSec)
                {
                    sessions.Add(cur);
                    cur = new Session(list[i]);
                }
                else cur.Last = list[i];
            }
            sessions.Add(cur);

            // 稼働日の枠は [その日の dayStart, 24 時間後 - 1 分]。バッファがはみ出しても枠に収める
            var head = sessions[0];
            var tail = sessions[^1];
            var dayBase = Dates.LocalDayStartEpoch(head.First.Ts - dayStart * 60.0, date, tz) + dayStart * 60.0;
            var dayEnd = dayBase + 24 * 3600 - 60;
            var startEpoch = Math.Max(head.First.Ts - Before(head.First), dayBase);
            var endEpoch = Math.Min(tail.Last.Ts + After(tail.Last), dayEnd);

            // 分に丸めて、稼働 = 終了 - 開始 - 休憩 が貼り付け先でも合うようにする
            var startMinAbs = (long)Dates.JsRound(startEpoch / 60);
            var endMinAbs = (long)Dates.JsRound(endEpoch / 60);
            var spanMin = (int)(endMinAbs - startMinAbs);

            double workSec = 0;
            foreach (var s in sessions) workSec += s.Last.Ts - s.First.Ts + Before(s.First) + After(s.Last);
            var workMin = Math.Min(spanMin, (int)Dates.JsRound(workSec / 60));
            var breakMin = spanMin - workMin;

            var breaks = new List<BreakPeriod>();
            for (var i = 1; i < sessions.Count; i++)
            {
                breaks.Add(new(
                    Dates.ClockHMFrom(sessions[i - 1].Last.Ts + After(sessions[i - 1].Last), dayBase, dayStart),
                    Dates.ClockHMFrom(sessions[i].First.Ts - Before(sessions[i].First), dayBase, dayStart)));
            }

            var (notes, omitted) = CollectNotes(list, opts.NoteLevel, opts.MaxNotes);
            summaries.Add(new(
                date,
                Dates.ClockHMFrom(startEpoch, dayBase, dayStart),
                Dates.ClockHMFrom(endEpoch, dayBase, dayStart),
                breaks,
                breakMin,
                workMin,
                list.Count,
                sessions.Count,
                notes,
                omitted));
        }
        return summaries;
    }

    /// <summary>その日の作業の材料。ソースと名前の組でまとめ、多い順に並べる</summary>
    static (List<DayNote> Notes, int Omitted) CollectNotes(List<ActivityEvent> events, NoteLevel level, int max)
    {
        var counts = new Dictionary<string, (string Name, int Count, string Kind)>(StringComparer.Ordinal);
        var order = new List<string>();
        foreach (var e in events)
        {
            var name = level == NoteLevel.Detail ? (e.Label ?? e.Group) : (e.Group ?? e.Label);
            if (string.IsNullOrEmpty(name)) continue;
            var key = $"{e.Kind}\0{name}";
            if (counts.TryGetValue(key, out var hit)) counts[key] = hit with { Count = hit.Count + 1 };
            else
            {
                counts[key] = (name, 1, e.Kind);
                order.Add(key);
            }
        }

        var all = order.Select(k => counts[k])
            .OrderByDescending(n => n.Count)
            .ThenBy(n => n.Name, LocaleCompare.Instance)
            .Select(n => new DayNote(n.Name, n.Count, n.Kind))
            .ToList();
        return ([.. all.Take(max)], Math.Max(0, all.Count - max));
    }
}

/// <summary>
/// JS の localeCompare (ICU の既定の照合) に寄せた比べ方。ICU は持たない (chiseled に無い) ので、ASCII だけ ICU と同じ順を自前で持つ:
/// 空白・記号 (ICU の並び) &lt; 数字 &lt; 英字 (大文字小文字は区別しない)。全部同じなら小文字が先。ASCII の外 (かな・漢字) は符号の順
/// </summary>
public sealed class LocaleCompare : IComparer<string>
{
    public static readonly LocaleCompare Instance = new();

    // ICU の root の照合での ASCII の記号の並び
    const string Punctuation = " _-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$";

    static int Primary(char c)
    {
        var p = Punctuation.IndexOf(c, StringComparison.Ordinal);
        if (p >= 0) return p;
        if (char.IsAsciiDigit(c)) return 100 + (c - '0');
        if (char.IsAsciiLetter(c)) return 200 + (char.ToLowerInvariant(c) - 'a');
        return c < 0x80 ? 50 + c : 1000 + c;
    }

    public int Compare(string? x, string? y)
    {
        if (ReferenceEquals(x, y)) return 0;
        if (x is null) return -1;
        if (y is null) return 1;
        for (var i = 0; i < Math.Min(x.Length, y.Length); i++)
        {
            var d = Primary(x[i]).CompareTo(Primary(y[i]));
            if (d != 0) return d;
        }
        if (x.Length != y.Length) return x.Length.CompareTo(y.Length);
        // 字は同じで大文字小文字だけ違う: 小文字が先
        for (var i = 0; i < x.Length; i++)
        {
            if (x[i] == y[i]) continue;
            if (char.IsAsciiLetterLower(x[i]) && char.IsAsciiLetterUpper(y[i])) return -1;
            if (char.IsAsciiLetterUpper(x[i]) && char.IsAsciiLetterLower(y[i])) return 1;
            return x[i].CompareTo(y[i]);
        }
        return 0;
    }
}
