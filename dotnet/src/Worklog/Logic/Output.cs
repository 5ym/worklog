using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace Worklog.Logic;

/// <summary>稼働表の書き出し (output.ts): 確認用の CSV と、貼り付け用の TSV</summary>
public static partial class Output
{
    /// <summary>ソース名を頭に付ける (`UZone` だけでは GitHub か Backlog か読めない)</summary>
    static string WithSource(DayNote n) => $"{Sources.LabelOf(n.Kind)} {n.Name}";

    static string NotesText(DaySummary s) =>
        s.Notes.Count == 0
            ? ""
            : string.Join(" / ", s.Notes.Select(n => n.Count > 1 ? $"{WithSource(n)}({n.Count})" : WithSource(n)))
              + (s.NotesOmitted > 0 ? $" ほか{s.NotesOmitted}件" : "");

    static string Int(int n) => n.ToString(CultureInfo.InvariantCulture);

    /// <summary>
    /// 確認用の CSV。overtime を渡すと労基法の区分の列が増える (貼り付け用 TSV には足さない)
    /// </summary>
    public static string ToCsv(IReadOnlyList<DaySummary> summaries, OvertimeReport? overtime = null)
    {
        string[] otHeader = ["所定内", "法内残業", "法定時間外", "深夜", "法定休日"];
        var byDate = new Dictionary<string, DayOvertime>(StringComparer.Ordinal);
        foreach (var d in overtime?.Days ?? []) byDate[d.Date] = d;
        IEnumerable<string> OtCells(string date)
        {
            if (overtime is null) return [];
            if (!byDate.TryGetValue(date, out var d)) return otHeader.Select(_ => "");
            return new[] { d.ScheduledMin, d.WithinLegalMin, d.StatutoryMin, d.NightMin, d.HolidayMin }.Select(m => Dates.FmtHM(m));
        }

        var header = new List<string> { "日付", "稼働開始", "稼働終了", "休憩回数", "休憩合計", "実働時間", "イベント数", "作業の材料", "休憩時間帯" };
        if (overtime is not null) header.AddRange(otHeader);

        var rows = new List<List<string>> { header };
        foreach (var s in summaries)
        {
            rows.Add([
                s.Date, s.Start, s.End, Int(s.Breaks.Count), Dates.FmtHM(s.BreakMin), Dates.FmtHM(s.WorkMin), Int(s.Count),
                NotesText(s), string.Join(" / ", s.Breaks.Select(b => $"{b.From}-{b.To}")), .. OtCells(s.Date),
            ]);
        }

        var total = new List<string>
        {
            "合計", "", "", Int(summaries.Sum(s => s.Breaks.Count)), Dates.FmtHM(summaries.Sum(s => s.BreakMin)),
            Dates.FmtHM(summaries.Sum(s => s.WorkMin)), Int(summaries.Sum(s => s.Count)), "", "",
        };
        if (overtime is not null)
        {
            var t = overtime.Totals;
            total.AddRange(new[] { t.ScheduledMin, t.WithinLegalMin, t.StatutoryMin, t.NightMin, t.HolidayMin }.Select(m => Dates.FmtHM(m)));
        }
        rows.Add(total);

        static string Escape(string v) => v.AsSpan().IndexOfAny("\",\n") >= 0 ? $"\"{v.Replace("\"", "\"\"", StringComparison.Ordinal)}\"" : v;
        return string.Join("\n", rows.Select(r => string.Join(",", r.Select(Escape)))) + "\n";
    }

    /// <summary>月の全日を 1 行ずつ。行の位置がそのまま日付になる (活動の無い日は空行)</summary>
    static string EachDay(IReadOnlyList<DaySummary> summaries, string month, Func<DaySummary?, string> cell)
    {
        var byDate = new Dictionary<string, DaySummary>(StringComparer.Ordinal);
        foreach (var s in summaries) byDate[s.Date] = s;
        var (start, end) = Dates.MonthBounds(month);
        var sb = new StringBuilder();
        for (var date = start; string.CompareOrdinal(date, end) <= 0; date = Dates.AddDays(date, 1))
            sb.Append(cell(byDate.GetValueOrDefault(date))).Append('\n');
        return sb.ToString();
    }

    /// <summary>貼り付け用の 3 列 (開始・終了・休憩合計)。ヘッダ・合計行なし</summary>
    public static string ToPasteTsv(IReadOnlyList<DaySummary> summaries, string month) =>
        EachDay(summaries, month, s => s is not null ? $"{s.Start}\t{s.End}\t{Dates.FmtHM(s.BreakMin)}" : "\t\t");

    /// <summary>「業務内容」欄に貼る 1 列。件数は出さない。セルの中の改行は引用符で囲んで 1 セルにする</summary>
    public static string ToNotesTsv(IReadOnlyList<DaySummary> summaries, string month) =>
        EachDay(summaries, month, s => s is not null ? TsvField(NotesPlain(s)) : "");

    /// <summary>1 日分の業務内容。1 件 1 行の箇条書き (Excel のセルにも使う)</summary>
    public static string NotesPlain(DaySummary s)
    {
        var names = s.Notes.Select(n => JsText.Trim(ControlChars().Replace(WithSource(n), " "))).Where(n => n.Length > 0).ToList();
        if (s.NotesOmitted > 0) names.Add($"ほか{s.NotesOmitted}件");
        return string.Join("\n", names.Select(n => $"・{n}"));
    }

    static string TsvField(string value) =>
        value.AsSpan().IndexOfAny("\"\t\r\n") >= 0 ? $"\"{value.Replace("\"", "\"\"", StringComparison.Ordinal)}\"" : value;

    [GeneratedRegex("[\t\r\n]+")]
    private static partial Regex ControlChars();
}
