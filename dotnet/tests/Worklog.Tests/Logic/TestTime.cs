namespace Worklog.Tests.Logic;

static class TestTime
{
    /// <summary>JST の日時から epoch 秒 (JS の Date.UTC(y, m - 1, d, h - 9, min, s) / 1000)</summary>
    public static long Jst(int y, int m, int d, int h = 0, int min = 0, int s = 0) =>
        Utc(y, m, d, h - 9, min, s);

    /// <summary>UTC の日時から epoch 秒。時と分のはみ出しは繰り上げ・繰り下げる (Date.UTC と同じ)</summary>
    public static long Utc(int y, int m, int d, int h = 0, int min = 0, int s = 0) =>
        new DateTimeOffset(y, m, 1, 0, 0, 0, TimeSpan.Zero).AddDays(d - 1).AddHours(h).AddMinutes(min).AddSeconds(s).ToUnixTimeSeconds();
}
