namespace Worklog.Logic;

/// <summary>
/// ログイン前に見せるサンプルの稼働表 (sample.ts)。架空のイベントだけを作り、本番と同じ <see cref="Summary.Summarize"/> を通す
/// </summary>
public static class Sample
{
    /// <summary>架空の月 (実在の月だと「その月のデータ」と誤解されうるので固定)</summary>
    const string SampleMonth = "2026-06";

    static long Jst(int day, int h, int m) => new DateTimeOffset(2026, 6, 1, 0, 0, 0, TimeSpan.Zero).AddDays(day - 1).AddHours(h - 9).AddMinutes(m).ToUnixTimeSeconds();

    sealed record Spec(int Day, string Kind, string Label, string Group, (int H, int M)[] At);

    // ありそうな 3 日分。密度は実際の働き方に寄せてある。3 日目は日をまたぐ
    static readonly Spec[] Specs =
    [
        new(1, SourceKind.Slack, "#dev-team", "#dev-team", [(9, 5), (9, 42), (10, 25), (11, 10), (11, 48), (13, 15), (13, 58), (14, 40), (15, 25), (16, 10), (17, 0), (18, 5)]),
        new(1, SourceKind.Github, "billing-api: 請求書PDFの明細を修正", "billing-api", [(11, 40), (15, 50), (18, 0)]),
        new(2, SourceKind.Slack, "#dev-team", "#dev-team", [(10, 2), (10, 45), (11, 30), (12, 5), (13, 30), (14, 15), (15, 0), (15, 45), (16, 30), (17, 20), (18, 10), (19, 5)]),
        new(2, SourceKind.Jira, "BIL-482: 明細の丸め誤差", "明細の丸め誤差", [(10, 30), (14, 50), (18, 40)]),
        new(2, SourceKind.Jira, "BIL-479: 消費税の端数表示", "消費税の端数表示", [(11, 15), (16, 20)]),
        new(2, SourceKind.Github, "billing-api: 丸め処理をテストで固定", "billing-api", [(13, 5), (17, 40)]),
        new(3, SourceKind.Slack, "#dev-team", "#dev-team", [(9, 35), (10, 20), (11, 5), (11, 50), (13, 20), (14, 5), (14, 50), (15, 40), (16, 25), (17, 10), (18, 0), (19, 30), (20, 15), (21, 0), (21, 50)]),
        new(3, SourceKind.Github, "billing-api: 締め処理のリトライを追加", "billing-api", [(22, 40), (23, 30), (24, 20)]),
    ];

    public static List<DaySummary> SampleSummaries(NoteLevel noteLevel = NoteLevel.Project)
    {
        var events = Specs.SelectMany(s => s.At.Select(t => new ActivityEvent(Jst(s.Day, t.H, t.M), s.Kind, s.Label, s.Group)));
        return Summary.Summarize(events, new(Defaults.Tz, SampleMonth, Defaults.BreakMinutes, Defaults.PerMsgMinutes) { NoteLevel = noteLevel });
    }
}
