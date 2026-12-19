using Worklog.Logic;

namespace Worklog.Tests.Logic;

/// <summary>dates.test.ts を写したもの (E2E から踏めない暦とタイムゾーンの境界)</summary>
[TestClass]
public sealed class DatesTests
{
    [TestMethod]
    public void うるう年の2月末を出す()
    {
        Assert.AreEqual("2026-02-28", Dates.MonthBounds("2026-02").End);
        Assert.AreEqual("2028-02-29", Dates.MonthBounds("2028-02").End);
    }

    [TestMethod]
    public void 年をまたいで月を足し引きできる()
    {
        Assert.AreEqual("2025-12", Dates.AddMonths("2026-01", -1));
        Assert.AreEqual("2027-01", Dates.AddMonths("2026-12", 1));
    }

    [TestMethod]
    public void 同じ瞬間でもtzによって月が変わる()
    {
        var boundary = new DateTimeOffset(2025, 12, 31, 16, 0, 0, TimeSpan.Zero);
        Assert.AreEqual("2026-01", Dates.CurrentMonth(boundary, "Asia/Tokyo"));
        Assert.AreEqual("2025-12", Dates.CurrentMonth(boundary, "UTC"));
        Assert.AreEqual("2025-12", Dates.PreviousMonth(boundary, "Asia/Tokyo"));
    }

    [TestMethod]
    public void 分に丸める境界は30秒()
    {
        var tz = Dates.Zone("Asia/Tokyo");
        Assert.AreEqual("10:00", Dates.ClockHM(TestTime.Utc(2026, 6, 1, 1, 0, 29), tz));
        Assert.AreEqual("10:01", Dates.ClockHM(TestTime.Utc(2026, 6, 1, 1, 0, 30), tz));
    }

    [TestMethod]
    public void 日の終わりは30秒引いて23時59分に丸まる()
    {
        var tz = Dates.Zone("Asia/Tokyo");
        var near = TestTime.Utc(2026, 6, 15, 3, 0);
        Assert.AreEqual("0:00", Dates.ClockHM(Dates.LocalDayStartEpoch(near, "2026-06-15", tz), tz));
        Assert.AreEqual("23:59", Dates.ClockHM(Dates.LocalDayEndEpoch(near, "2026-06-15", tz), tz));
    }

    [TestMethod]
    public void DSTの切り替わる日でも当日内に収まる()
    {
        var tz = Dates.Zone("America/New_York");
        var near = TestTime.Utc(2026, 3, 8, 18, 0);
        var start = Dates.LocalDayStartEpoch(near, "2026-03-08", tz);
        var end = Dates.LocalDayEndEpoch(near, "2026-03-08", tz);
        Assert.AreEqual("2026-03-08", Dates.Local(start, tz).Date);
        Assert.AreEqual("2026-03-08", Dates.Local(end, tz).Date);
        Assert.AreEqual("0:00", Dates.ClockHM(start, tz));
        Assert.AreEqual("23:59", Dates.ClockHM(end, tz));
    }

    [TestMethod]
    public void 不正なタイムゾーンを弾く()
    {
        Assert.IsTrue(Dates.IsValidTimeZone("Asia/Tokyo"));
        Assert.IsTrue(Dates.IsValidTimeZone("UTC"));
        Assert.IsTrue(Dates.IsValidTimeZone("America/New_York"));
        Assert.IsFalse(Dates.IsValidTimeZone("garbage"));
        Assert.IsFalse(Dates.IsValidTimeZone(""));
        Assert.IsFalse(Dates.IsValidTimeZone("Asia/Nowhere"));
    }

    [TestMethod]
    public void 月の形を確かめる()
    {
        Assert.IsTrue(Dates.IsValidMonth("2026-07"));
        Assert.IsFalse(Dates.IsValidMonth("2026-13"));
        Assert.IsFalse(Dates.IsValidMonth("2026-07\n"));
        Assert.IsFalse(Dates.IsValidMonth(null));
        // 全角の数字は通さない (.NET の \d は Unicode の数字にも当たる)
        Assert.IsFalse(Dates.IsValidMonth("２０２６-07"));
    }

    [TestMethod]
    public void タイムゾーンは大文字小文字を問わずIANAの名前だけ受ける()
    {
        Assert.IsTrue(Dates.IsValidTimeZone("Asia/Tokyo"));
        Assert.IsTrue(Dates.IsValidTimeZone("asia/tokyo"));
        Assert.IsTrue(Dates.IsValidTimeZone("UTC"));
        Assert.IsFalse(Dates.IsValidTimeZone("posix/Asia/Tokyo"));
        Assert.IsFalse(Dates.IsValidTimeZone("localtime"));
        Assert.IsFalse(Dates.IsValidTimeZone("Not/AZone"));
        // ICU が受ける古い ID と固定のずれ
        Assert.AreEqual(TimeSpan.FromHours(9), Dates.Zone("JST").BaseUtcOffset);
        Assert.AreEqual(TimeSpan.FromHours(9), Dates.Zone("+09:00").BaseUtcOffset);
    }
}
