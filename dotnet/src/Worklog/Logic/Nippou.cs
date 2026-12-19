namespace Worklog.Logic;

/// <summary>
/// 1 日分の日報の下書き (nippou.ts)。埋めるのは「やったこと」だけで、明日やること・所感は見出しだけ置く。件数は出さない
/// </summary>
public static class Nippou
{
    static readonly string[] Dow = ["日", "月", "火", "水", "木", "金", "土"];

    /// <summary>YYYY-MM-DD の曜日 (日〜土)</summary>
    public static string WeekdayLabel(string date) => Dow[Overtime.DayOfWeek(date)];

    public static string FormatNippou(DaySummary s)
    {
        var notes = Output.NotesPlain(s);
        string[] lines =
        [
            $"{s.Date}（{WeekdayLabel(s.Date)}）",
            "",
            "■ 稼働",
            $"{s.Start}〜{s.End}（休憩 {Dates.FmtHM(s.BreakMin)}、実働 {Dates.FmtHM(s.WorkMin)}）",
            "",
            "■ やったこと",
            notes.Length > 0 ? notes : "・",
            "",
            "■ 明日やること",
            "・",
            "",
            "■ 所感",
            "・",
        ];
        return string.Join("\n", lines) + "\n";
    }
}
