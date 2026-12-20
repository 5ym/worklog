using Worklog.Logic;

namespace Worklog.Tests.Logic;

/// <summary>overtime.test.ts を写したもの (週 40 時間の按分や深夜の重なりは E2E から作りにくい)</summary>
[TestClass]
public sealed class OvertimeTests
{
    static DaySummary Day(string date, string start, string end, int workMin, BreakPeriod[]? breaks = null) =>
        new(date, start, end, breaks ?? [], 0, workMin, 1, 1, [], 0);

    // 2026-07-06 は月曜。週は日曜起算なので 2026-07-05 (日) 始まり
    const string Mon = "2026-07-06", Tue = "2026-07-07", Wed = "2026-07-08", Thu = "2026-07-09", Fri = "2026-07-10", Sat = "2026-07-11", Sun = "2026-07-05";

    static WorkRules Rules() => WorkRules.Default;

    [TestMethod]
    public void 所定8時間ちょうどなら残業は出ない()
    {
        var r = Overtime.ComputeOvertime([Day(Mon, "9:00", "18:00", 480)], Rules());
        Assert.AreEqual((480, 0, 0), (r.Days[0].ScheduledMin, r.Days[0].WithinLegalMin, r.Days[0].StatutoryMin));
        Assert.AreEqual(0, r.Totals.OvertimeMin);
    }

    [TestMethod]
    public void 一日8時間を超えた分は法定時間外になる()
    {
        var r = Overtime.ComputeOvertime([Day(Mon, "9:00", "21:00", 660)], Rules());
        Assert.AreEqual((480, 0, 180), (r.Days[0].ScheduledMin, r.Days[0].WithinLegalMin, r.Days[0].StatutoryMin));
    }

    [TestMethod]
    public void 所定7時間なら7から8時間は法内残業()
    {
        var r = Overtime.ComputeOvertime([Day(Mon, "9:00", "18:00", 480)], Rules() with { ScheduledDailyMinutes = 420 });
        Assert.AreEqual((420, 60, 0), (r.Days[0].ScheduledMin, r.Days[0].WithinLegalMin, r.Days[0].StatutoryMin));
        Assert.AreEqual(60, r.Totals.OvertimeMin);
        Assert.AreEqual(0, r.Totals.StatutoryMin);
    }

    [TestMethod]
    public void 一日8時間以内でも週40時間を超えたら法定時間外()
    {
        var r = Overtime.ComputeOvertime([.. new[] { Mon, Tue, Wed, Thu, Fri, Sat }.Select(d => Day(d, "9:00", "18:00", 480))], Rules());
        Assert.AreEqual(480, r.Totals.StatutoryMin);
        Assert.AreEqual(0, r.Days[4].StatutoryMin);
        Assert.AreEqual(480, r.Days[5].StatutoryMin);
    }

    [TestMethod]
    public void 一日8時間超の分を週40時間で二重に数えない()
    {
        var r = Overtime.ComputeOvertime([Day(Mon, "9:00", "20:00", 600), .. new[] { Tue, Wed, Thu, Fri }.Select(d => Day(d, "9:00", "18:00", 480))], Rules());
        Assert.AreEqual(120, r.Totals.StatutoryMin);
    }

    [TestMethod]
    public void 週をまたぐと累計はリセットされる()
    {
        Assert.AreEqual(Sun, Overtime.WeekKey(Sun));
        Assert.AreEqual(Sun, Overtime.WeekKey(Sat));
        Assert.AreEqual("2026-07-12", Overtime.WeekKey("2026-07-12"));
    }

    [TestMethod]
    public void 法定休日の労働は別枠で週40時間にも入れない()
    {
        var r = Overtime.ComputeOvertime([Day(Sun, "9:00", "18:00", 480), .. new[] { Mon, Tue, Wed, Thu, Fri }.Select(d => Day(d, "9:00", "18:00", 480))], Rules());
        Assert.IsTrue(r.Days[0].IsLegalHoliday);
        Assert.AreEqual(480, r.Days[0].HolidayMin);
        Assert.AreEqual(0, r.Days[0].StatutoryMin);
        Assert.AreEqual(480, r.Totals.HolidayMin);
        Assert.AreEqual(0, r.Totals.StatutoryMin);
    }

    [TestMethod]
    public void 法定休日の曜日を変えられる() =>
        Assert.IsTrue(Overtime.ComputeOvertime([Day(Sat, "9:00", "18:00", 480)], Rules() with { LegalHolidayDow = 6 }).Days[0].IsLegalHoliday);

    [TestMethod]
    public void 二十二時以降を深夜として数える() =>
        Assert.AreEqual(90, Overtime.ComputeOvertime([Day(Mon, "18:00", "23:30", 330)], Rules()).Days[0].NightMin);

    [TestMethod]
    public void 五時前も深夜になる() => Assert.AreEqual(120, Overtime.NightMinutes([(180, 420)]));

    [TestMethod]
    public void 深夜は他の区分と重複して数える()
    {
        var d = Overtime.ComputeOvertime([Day(Mon, "13:00", "23:00", 600)], Rules()).Days[0];
        Assert.AreEqual(120, d.StatutoryMin);
        Assert.AreEqual(60, d.NightMin);
        Assert.AreEqual(600, d.ScheduledMin + d.WithinLegalMin + d.StatutoryMin);
    }

    [TestMethod]
    public void 休憩中は深夜に数えない()
    {
        var d = Day(Mon, "20:00", "24:00", 180, [new("22:00", "23:00")]);
        Assert.AreSequenceEqual(new[] { (1200, 1320), (1380, 1440) }, Overtime.WorkedIntervals(d));
        Assert.AreEqual(60, Overtime.NightMinutes(Overtime.WorkedIntervals(d)));
    }

    [TestMethod]
    public void 固定残業の範囲内なら超過は出ない()
    {
        var r = Overtime.ComputeOvertime([Day(Mon, "9:00", "20:00", 600)], Rules() with { FixedOvertimeMinutes = 20 * 60 });
        Assert.AreEqual(120, r.Totals.StatutoryMin);
        Assert.AreEqual(0, r.Totals.BeyondFixedMin);
        Assert.AreEqual(20 * 60 - 120, r.Totals.FixedRemainingMin);
    }

    [TestMethod]
    public void 固定残業を超えた分だけを超過として出す()
    {
        var r = Overtime.ComputeOvertime([.. new[] { Mon, Tue, Wed, Thu, Fri }.Select(d => Day(d, "9:00", "21:00", 660))], Rules() with { FixedOvertimeMinutes = 600 });
        Assert.AreEqual(900, r.Totals.StatutoryMin);
        Assert.AreEqual(300, r.Totals.BeyondFixedMin);
        Assert.AreEqual(0, r.Totals.FixedRemainingMin);
    }

    [TestMethod]
    public void 二十四時以降の表記でも深夜として数える()
    {
        var d = Day(Mon, "22:00", "25:30", 210);
        Assert.AreSequenceEqual(new[] { (1320, 1530) }, Overtime.WorkedIntervals(d));
        Assert.AreEqual(210, Overtime.NightMinutes(Overtime.WorkedIntervals(d)));
    }

    [TestMethod]
    public void 翌朝5時を過ぎた分は深夜に数えない() => Assert.AreEqual(180, Overtime.NightMinutes([(26 * 60, 30 * 60)]));

    [TestMethod]
    public void 時間の長さは負と2桁超を壊さない()
    {
        Assert.AreEqual("125:05", Overtime.FmtDuration(7505));
        Assert.AreEqual("-1:30", Overtime.FmtDuration(-90));
    }
}
