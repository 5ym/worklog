using System.Globalization;

namespace Worklog.Logic;

/// <summary>1 日の労基法の区分ごとの内訳。深夜は他の区分と重なる</summary>
public sealed record DayOvertime(
    string Date,
    int WorkMin,
    int ScheduledMin,
    int WithinLegalMin,
    int StatutoryMin,
    int NightMin,
    int HolidayMin,
    bool IsLegalHoliday);

/// <summary>月の合計。OvertimeMin は法内残業 + 法定時間外</summary>
public sealed record OvertimeTotals(
    int WorkMin,
    int ScheduledMin,
    int WithinLegalMin,
    int StatutoryMin,
    int NightMin,
    int HolidayMin,
    int OvertimeMin,
    int FixedOvertimeMinutes,
    int BeyondFixedMin,
    int FixedRemainingMin);

public sealed record OvertimeReport(WorkRules Rules, IReadOnlyList<DayOvertime> Days, OvertimeTotals Totals);

/// <summary>
/// 稼働時間を労基法の区分に割り振る (overtime.ts)。出すのは時間の内訳だけで、割増率も金額も計算しない
/// </summary>
public static class Overtime
{
    /// <summary>1 日 8 時間 (32 条 2 項)</summary>
    public const int DailyLegalMinutes = 8 * 60;
    /// <summary>週 40 時間 (32 条 1 項)</summary>
    public const int WeeklyLegalMinutes = 40 * 60;
    /// <summary>深夜は 22 時〜翌 5 時 (37 条 4 項)</summary>
    public const int NightStartMinute = 22 * 60;
    public const int NightEndMinute = 5 * 60;

    static int ToMinutes(string hm)
    {
        var parts = hm.Split(':');
        static double Num(string? s) => s is not null && double.TryParse(s, NumberStyles.Float, CultureInfo.InvariantCulture, out var v) && double.IsFinite(v) ? v : double.NaN;
        var h = Num(parts[0]);
        var m = Num(parts.Length > 1 ? parts[1] : null);
        return (int)((double.IsFinite(h) ? h : 0) * 60 + (double.IsFinite(m) ? m : 0));
    }

    static DateOnly ParseDate(string date) => DateOnly.ParseExact(date, "yyyy-MM-dd", CultureInfo.InvariantCulture);

    /// <summary>曜日 (0 = 日曜)</summary>
    public static int DayOfWeek(string date) => (int)ParseDate(date).DayOfWeek;

    /// <summary>日曜起算の週のキー (その週の日曜の日付)</summary>
    public static string WeekKey(string date)
    {
        var d = ParseDate(date);
        return d.AddDays(-(int)d.DayOfWeek).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
    }

    /// <summary>開始〜終了から休憩を抜いた、働いていた時間帯 (分)</summary>
    public static List<(int From, int To)> WorkedIntervals(DaySummary day)
    {
        var start = ToMinutes(day.Start);
        var end = ToMinutes(day.End);
        var gaps = day.Breaks.Select(b => (From: ToMinutes(b.From), To: ToMinutes(b.To))).Where(g => g.To > g.From).OrderBy(g => g.From).ToList();

        var output = new List<(int, int)>();
        var cursor = start;
        foreach (var (from, to) in gaps)
        {
            if (from > cursor) output.Add((cursor, Math.Min(from, end)));
            cursor = Math.Max(cursor, to);
        }
        if (cursor < end) output.Add((cursor, end));
        return [.. output.Where(i => i.Item2 > i.Item1)];
    }

    /// <summary>深夜帯との重なり。稼働日は 24 時を超えて書くので翌 29:00 まで見る</summary>
    public static int NightMinutes(IEnumerable<(int From, int To)> intervals)
    {
        var bands = new List<(int, int)>();
        for (var day = 0; day <= 1; day++)
        {
            bands.Add((day * 1440, day * 1440 + NightEndMinute));
            bands.Add((day * 1440 + NightStartMinute, (day + 1) * 1440));
        }
        var total = 0;
        foreach (var (a, b) in intervals)
            foreach (var (c, d) in bands) total += Math.Max(0, Math.Min(b, d) - Math.Max(a, c));
        return total;
    }

    /// <summary>
    /// 日ごとの内訳。週 40 時間の超過分はその週の後ろの日から法定時間外へ回す。1 日 8 時間超の分は二重に数えない
    /// </summary>
    public static OvertimeReport ComputeOvertime(IEnumerable<DaySummary> summaries, WorkRules rules)
    {
        var byWeek = new Dictionary<string, int>(StringComparer.Ordinal);
        var days = new List<DayOvertime>();

        foreach (var day in summaries.OrderBy(s => s.Date, StringComparer.Ordinal))
        {
            var workMin = day.WorkMin;
            var night = Math.Min(NightMinutes(WorkedIntervals(day)), workMin);
            if (DayOfWeek(day.Date) == rules.LegalHolidayDow)
            {
                // 法定休日の労働は別枠。週 40 時間の計算にも入れない
                days.Add(new(day.Date, workMin, 0, 0, 0, night, workMin, true));
                continue;
            }

            var overDaily = Math.Max(0, workMin - DailyLegalMinutes);
            var legalPart = workMin - overDaily;
            var week = WeekKey(day.Date);
            var before = byWeek.GetValueOrDefault(week);
            var after = before + legalPart;
            byWeek[week] = after;
            var overWeekly = Math.Max(0, after - WeeklyLegalMinutes) - Math.Max(0, before - WeeklyLegalMinutes);

            var scheduled = Math.Min(legalPart, rules.ScheduledDailyMinutes);
            var withinLegal = legalPart - scheduled;
            // 週 40 時間超は法内残業から先に法定時間外へ移す
            var fromWithin = Math.Min(withinLegal, overWeekly);
            withinLegal -= fromWithin;
            scheduled -= overWeekly - fromWithin;

            days.Add(new(day.Date, workMin, scheduled, withinLegal, overDaily + overWeekly, night, 0, false));
        }

        var statutory = days.Sum(d => d.StatutoryMin);
        var withinLegalTotal = days.Sum(d => d.WithinLegalMin);
        return new(rules, days, new(
            days.Sum(d => d.WorkMin),
            days.Sum(d => d.ScheduledMin),
            withinLegalTotal,
            statutory,
            days.Sum(d => d.NightMin),
            days.Sum(d => d.HolidayMin),
            withinLegalTotal + statutory,
            rules.FixedOvertimeMinutes,
            // 固定残業が充てられるのは法定時間外だけ
            Math.Max(0, statutory - rules.FixedOvertimeMinutes),
            Math.Max(0, rules.FixedOvertimeMinutes - statutory)));
    }

    /// <summary>分を "12:30" に。月の合計で時間が 2 桁を超えても壊さない</summary>
    public static string FmtDuration(double min)
    {
        var sign = min < 0 ? "-" : "";
        var abs = (long)Math.Abs(Dates.JsRound(min));
        return $"{sign}{abs / 60}:{abs % 60:00}";
    }
}
