using System.Collections.Concurrent;
using System.Globalization;
using System.Text.RegularExpressions;

namespace Worklog.Logic;

/// <summary>取得する期間 (両端を含む暦日)。月の稼働表は月初〜月末、日報は 1 日だけ</summary>
public sealed record DateRange(string Start, string End);

/// <summary>epoch 秒を、あるタイムゾーンの暦日と時刻にしたもの</summary>
public readonly record struct LocalParts(string Date, string Time);

/// <summary>
/// 日付・タイムゾーン (src/lib/worklog/dates.ts)。JS の Intl.DateTimeFormat の代わりに TimeZoneInfo を使う。
/// 時刻の表示はどれも自前で組むので、ICU (カルチャ) は要らない
/// </summary>
public static partial class Dates
{
    static readonly ConcurrentDictionary<string, TimeZoneInfo?> Zones = new(StringComparer.Ordinal);

    /// <summary>IANA の名前からタイムゾーン。無い名前は null (Intl の RangeError の代わり)</summary>
    public static TimeZoneInfo? FindZone(string tz) => Zones.GetOrAdd(tz, static id =>
    {
        if (id.Length == 0 || id.Contains("..", StringComparison.Ordinal)) return null;
        if (string.Equals(id, "UTC", StringComparison.OrdinalIgnoreCase)) return TimeZoneInfo.Utc;
        return TimeZoneInfo.TryFindSystemTimeZoneById(id, out var z) ? z : null;
    });

    /// <summary>タイムゾーンを引く。無ければ例外 (検証は呼ぶ側で <see cref="IsValidTimeZone"/> を通しておく)</summary>
    public static TimeZoneInfo Zone(string tz) => FindZone(tz) ?? throw new ArgumentException($"Invalid time zone specified: {tz}", nameof(tz));

    /// <summary>受け付けるタイムゾーンか。不正な値をそのまま使うと落ちるので、入力の検証に使う</summary>
    public static bool IsValidTimeZone(string tz) => FindZone(tz) is not null;

    public static string AddDays(string date, int n) =>
        DateOnly.ParseExact(date, "yyyy-MM-dd", CultureInfo.InvariantCulture).AddDays(n).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);

    /// <summary>"2026-07" → { 2026-07-01, 2026-07-31 }</summary>
    public static DateRange MonthBounds(string month)
    {
        var (y, m) = ParseMonth(month);
        return new($"{month}-01", $"{month}-{DateTime.DaysInMonth(y, m):00}");
    }

    static (int Y, int M) ParseMonth(string month) =>
        (int.Parse(month.AsSpan(0, 4), CultureInfo.InvariantCulture), int.Parse(month.AsSpan(5, 2), CultureInfo.InvariantCulture));

    /// <summary>epoch 秒 → { "YYYY-MM-DD", "HH:MM:SS" } (指定タイムゾーン)</summary>
    public static LocalParts Local(long epochSec, TimeZoneInfo tz)
    {
        var t = TimeZoneInfo.ConvertTime(DateTimeOffset.FromUnixTimeSeconds(epochSec), tz);
        return new(t.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture), t.ToString("HH:mm:ss", CultureInfo.InvariantCulture));
    }

    /// <summary>分 → "H:MM"</summary>
    public static string FmtHM(long min) => $"{FloorDiv(min, 60)}:{(min % 60).ToString(CultureInfo.InvariantCulture).PadLeft(2, '0')}";

    /// <summary>epoch 秒 → 分に丸めた時刻 "H:MM" (先頭のゼロなし)</summary>
    public static string ClockHM(double epochSec, TimeZoneInfo tz)
    {
        var rounded = (long)JsRound(epochSec / 60) * 60;
        var time = Local(rounded, tz).Time;
        return $"{int.Parse(time.AsSpan(0, 2), CultureInfo.InvariantCulture)}:{time.Substring(3, 2)}";
    }

    /// <summary>
    /// 稼働日の始まりの時刻 (0 時からの分)。既定は 5:00。暦日で切ると深夜まで働いた人の稼働が 2 日に割れる
    /// </summary>
    public const int DefaultDayStartMinutes = 5 * 60;

    /// <summary>その時刻が属する「稼働日」。dayStartMinutes より前は前日に寄せる</summary>
    public static string WorkDate(long epochSec, TimeZoneInfo tz, int dayStartMinutes) => Local(epochSec - dayStartMinutes * 60L, tz).Date;

    /// <summary>稼働日をまたいだ時刻を 25:30 のように 24 時以降で書く</summary>
    public static string ClockHMFrom(double epochSec, long dayBaseEpoch, int dayStartMinutes)
    {
        var min = (long)JsRound((epochSec - dayBaseEpoch) / 60) + dayStartMinutes;
        return $"{FloorDiv(min, 60)}:{FloorMod(min, 60):00}";
    }

    /// <summary>date (tz 基準) の 00:00:00 に当たる epoch 秒を二分探索で求める。nearTs はその日付の中の既知の時刻</summary>
    public static long LocalDayStartEpoch(long nearTs, string date, TimeZoneInfo tz)
    {
        var lo = nearTs - 26 * 3600; // DST があっても確実に前日に届く
        var hi = nearTs; // 不変条件: Local(hi).Date == date
        while (hi - lo > 1)
        {
            var mid = FloorDiv(lo + hi, 2);
            if (Local(mid, tz).Date == date) hi = mid;
            else lo = mid;
        }
        return hi;
    }

    /// <summary>
    /// date (tz 基準) の 23:59:59 に当たる epoch 秒。呼ぶ側が分に丸めるので、30 秒引いて必ず 23:59 側に丸まるようにする
    /// </summary>
    public static long LocalDayEndEpoch(long nearTs, string date, TimeZoneInfo tz)
    {
        var lo = nearTs;
        var hi = nearTs + 26 * 3600;
        while (hi - lo > 1)
        {
            var mid = -FloorDiv(-(lo + hi), 2); // Math.ceil
            if (Local(mid, tz).Date == date) lo = mid;
            else hi = mid;
        }
        return lo - 30;
    }

    /// <summary>tz 基準の当月 "YYYY-MM"</summary>
    public static string CurrentMonth(DateTimeOffset now, string tz) => Local(now.ToUnixTimeSeconds(), Zone(tz)).Date[..7];

    /// <summary>"YYYY-MM" に n か月足す (負で戻る)</summary>
    public static string AddMonths(string month, int n)
    {
        var (y, m) = ParseMonth(month);
        return new DateOnly(y, m, 1).AddMonths(n).ToString("yyyy-MM", CultureInfo.InvariantCulture);
    }

    /// <summary>tz 基準の前月</summary>
    public static string PreviousMonth(DateTimeOffset now, string tz) => AddMonths(CurrentMonth(now, tz), -1);

    /// <summary>"YYYY-MM" の形か (01〜12 月)</summary>
    public static bool IsValidMonth(string? month) => month is not null && MonthPattern().IsMatch(month);

    [GeneratedRegex(@"^\d{4}-(0[1-9]|1[0-2])\z")]
    private static partial Regex MonthPattern();

    public static long FloorDiv(long a, long b) => (long)Math.Floor((double)a / b);

    public static long FloorMod(long a, long b) => ((a % b) + b) % b;

    /// <summary>JS の Math.round (0.5 は +∞ 側へ)</summary>
    public static double JsRound(double x) => Math.Floor(x + 0.5);
}
