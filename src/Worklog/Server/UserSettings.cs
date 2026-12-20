using System.Globalization;
using System.Text.RegularExpressions;
using Worklog.Data;
using Worklog.Logic;

namespace Worklog.Server;

/// <summary>推定のパラメータ (settings.ts の EstimationParams)</summary>
/// <param name="DayStartMinutes">稼働日の始まり (0 時からの分)。5:00 なら 300</param>
public sealed record EstimationParams(int BreakMinutes, int PerMsgMinutes, string Tz, int DayStartMinutes)
{
    public static readonly EstimationParams Global = new(Defaults.BreakMinutes, Defaults.PerMsgMinutes, Defaults.Tz, Dates.DefaultDayStartMinutes);
}

/// <summary>
/// 推定のパラメータの既定値を人ごとに保存する (旧 TS 版の lib/server/settings.ts)。
/// 保存値は生成のときの既定で、URL のクエリはこれまでどおり上書きできる
/// </summary>
public sealed partial class UserSettings(Db db)
{
    /// <summary>分の入力。0〜24 時間の外や数でないものは既定へ (Number(raw) と同じ読み方)</summary>
    public static int SanitizeMinutes(double n, int fallback) =>
        double.IsFinite(n) && n >= 0 && n <= 24 * 60 ? (int)Dates.JsRound(n) : fallback;

    public static int SanitizeMinutes(string? raw, int fallback) => SanitizeMinutes(JsNumber.Parse(raw), fallback);

    /// <summary>時刻の入力を「0 時からの分」に。"05:00" も分の数も受ける (今のリンクを壊さないため)</summary>
    public static int SanitizeMinutesOfDay(string? raw, int fallback)
    {
        if (raw is not null && TimeInput().Match(raw) is { Success: true } m)
        {
            var min = int.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture) * 60 + int.Parse(m.Groups[2].Value, CultureInfo.InvariantCulture);
            return min is >= 0 and < 24 * 60 ? min : fallback;
        }
        return SanitizeMinutes(raw, fallback);
    }

    /// <summary>分を "05:00" に (&lt;input type="time"&gt; の value)</summary>
    public static string ToTimeInput(int min) => $"{min / 60:00}:{min % 60:00}";

    /// <summary>不正なタイムゾーンは既定へ</summary>
    public static string SanitizeTimeZone(string? raw, string fallback)
    {
        var tz = raw is null ? "" : Logic.JsText.Trim(raw);
        return tz.Length > 0 && Dates.IsValidTimeZone(tz) ? tz : fallback;
    }

    [GeneratedRegex(@"^([0-9]{1,2}):([0-9]{2})\z")]
    private static partial Regex TimeInput();

    sealed class Row
    {
        public int BreakMinutes { get; set; }
        public int PerMsgMinutes { get; set; }
        public string Tz { get; set; } = "";
        public int DayStartMinutes { get; set; }
    }

    public EstimationParams? GetSaved(string userId)
    {
        using var c = db.Open();
        var row = c.Query<Row>("SELECT break_minutes, per_msg_minutes, tz, day_start_minutes FROM user_settings WHERE user_id = @userId", Sql.Args(new { userId })).FirstOrDefault();
        return row is null ? null : new(row.BreakMinutes, row.PerMsgMinutes, row.Tz, row.DayStartMinutes);
    }

    /// <summary>保存値があればそれ、無ければ全体の既定</summary>
    public EstimationParams GetEffectiveDefaults(string userId) => GetSaved(userId) ?? EstimationParams.Global;

    /// <summary>フォームからの保存 (値の検証もここでする)。稼働日の始まりは "05:00" でも分でも受ける</summary>
    public void Save(string userId, double breakMinutes, double perMsgMinutes, string? tz, string? dayStartMinutes)
    {
        using var c = db.Open();
        c.Execute("""
            INSERT INTO user_settings
              (user_id, break_minutes, per_msg_minutes, tz, day_start_minutes, updated_at)
            VALUES (@userId, @breakMinutes, @perMsg, @tz, @dayStart, @now)
            ON CONFLICT (user_id)
            DO UPDATE SET break_minutes = excluded.break_minutes,
                          per_msg_minutes = excluded.per_msg_minutes,
                          tz = excluded.tz,
                          day_start_minutes = excluded.day_start_minutes,
                          updated_at = excluded.updated_at
            """, new
        {
            userId,
            breakMinutes = SanitizeMinutes(breakMinutes, Defaults.BreakMinutes),
            perMsg = SanitizeMinutes(perMsgMinutes, Defaults.PerMsgMinutes),
            tz = SanitizeTimeZone(tz, Defaults.Tz),
            dayStart = SanitizeMinutesOfDay(dayStartMinutes, Dates.DefaultDayStartMinutes),
            now = Db.NowSec(),
        });
    }

    public void Clear(string userId)
    {
        using var c = db.Open();
        c.Execute("DELETE FROM user_settings WHERE user_id = @userId", new { userId });
    }
}

/// <summary>
/// 労務条件 (所定労働時間・法定休日・固定残業) の保存 (旧 TS 版の lib/server/work-rules.ts)。
/// 推定のパラメータとはテーブルを分けている (あちらは既定値を決めるための集計の対象)
/// </summary>
public sealed class WorkRulesStore(Db db)
{
    /// <summary>固定残業は月あたりなので、日の上限ではなく月の現実的な上限で丸める</summary>
    public const int MaxFixedOvertimeMinutes = 200 * 60;

    /// <summary>0〜max の範囲に収める。外や数でないものは既定へ</summary>
    public static int SanitizeWorkMinutes(double n, int fallback, int max = 24 * 60) =>
        double.IsFinite(n) && n >= 0 && n <= max ? (int)Dates.JsRound(n) : fallback;

    /// <summary>曜日は 0〜6 だけ</summary>
    public static int SanitizeDow(double n, int fallback) => double.IsFinite(n) && n == Math.Floor(n) && n is >= 0 and <= 6 ? (int)n : fallback;

    sealed class Row
    {
        public int ScheduledDailyMinutes { get; set; }
        public int LegalHolidayDow { get; set; }
        public int FixedOvertimeMinutes { get; set; }
        public bool Enabled { get; set; }
    }

    public WorkRules Get(string userId)
    {
        using var c = db.Open();
        var row = c.Query<Row>("SELECT scheduled_daily_minutes, legal_holiday_dow, fixed_overtime_minutes, enabled FROM work_rules WHERE user_id = @userId", Sql.Args(new { userId })).FirstOrDefault();
        return row is null ? WorkRules.Default : new(row.ScheduledDailyMinutes, row.LegalHolidayDow, row.FixedOvertimeMinutes, row.Enabled);
    }

    /// <summary>フォームからの保存 (Number(form.get(...)) の値をそのまま受け、範囲外は既定へ)</summary>
    public void Save(string userId, double scheduledDailyMinutes, double legalHolidayDow, double fixedOvertimeMinutes, bool enabled)
    {
        using var c = db.Open();
        c.Execute("""
            INSERT INTO work_rules
              (user_id, scheduled_daily_minutes, legal_holiday_dow, fixed_overtime_minutes, enabled, updated_at)
            VALUES (@userId, @scheduled, @dow, @fixedMin, @enabled, @now)
            ON CONFLICT (user_id) DO UPDATE SET
              scheduled_daily_minutes = excluded.scheduled_daily_minutes,
              legal_holiday_dow = excluded.legal_holiday_dow,
              fixed_overtime_minutes = excluded.fixed_overtime_minutes,
              enabled = excluded.enabled,
              updated_at = excluded.updated_at
            """, new
        {
            userId,
            scheduled = SanitizeWorkMinutes(scheduledDailyMinutes, WorkRules.Default.ScheduledDailyMinutes),
            dow = SanitizeDow(legalHolidayDow, WorkRules.Default.LegalHolidayDow),
            fixedMin = SanitizeWorkMinutes(fixedOvertimeMinutes, 0, MaxFixedOvertimeMinutes),
            enabled = enabled ? 1 : 0,
            now = Db.NowSec(),
        });
    }

    public void Clear(string userId)
    {
        using var c = db.Open();
        c.Execute("DELETE FROM work_rules WHERE user_id = @userId", new { userId });
    }
}
