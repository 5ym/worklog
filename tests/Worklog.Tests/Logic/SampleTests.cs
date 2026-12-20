using System.Globalization;
using Worklog.Logic;

namespace Worklog.Tests.Logic;

/// <summary>sample.test.ts を写したもの。サンプルの数字が稼働表として不自然でないこと</summary>
[TestClass]
public sealed class SampleTests
{
    static readonly List<DaySummary> Days = Sample.SampleSummaries();

    [TestMethod]
    public void 三日ぶんが出る() => Assert.AreSequenceEqual(new[] { "2026-06-01", "2026-06-02", "2026-06-03" }, Days.Select(d => d.Date).ToArray());

    [TestMethod]
    public void 実働が現実的な範囲に収まる()
    {
        foreach (var d in Days)
        {
            Assert.IsGreaterThanOrEqualTo(7 * 60, d.WorkMin);
            Assert.IsLessThanOrEqualTo(13 * 60, d.WorkMin);
            Assert.IsLessThanOrEqualTo(3 * 60, d.BreakMin);
        }
    }

    [TestMethod]
    public void 日をまたぐ日が24時以降の表記で1行に収まる() => Assert.AreEqual("24:24", Days[2].End);

    [TestMethod]
    public void 作業の材料が案件ごとに出る()
    {
        Assert.AreSequenceEqual(new[] { "#dev-team", "billing-api" }, Days[0].Notes.Select(n => n.Name).ToArray());
        Assert.Contains("明細の丸め誤差", Days[1].Notes.Select(n => n.Name));
    }

    [TestMethod]
    public void 表示値の整合が崩れない()
    {
        static int ToMin(string hm) => int.Parse(hm.Split(':')[0], CultureInfo.InvariantCulture) * 60 + int.Parse(hm.Split(':')[1], CultureInfo.InvariantCulture);
        foreach (var d in Days) Assert.AreEqual(ToMin(d.End) - ToMin(d.Start), d.WorkMin + d.BreakMin);
    }
}
