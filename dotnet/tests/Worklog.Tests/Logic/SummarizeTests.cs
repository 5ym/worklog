using Worklog.Logic;

namespace Worklog.Tests.Logic;

/// <summary>summarize.test.ts を写したもの。E2E から作れない境界だけ</summary>
[TestClass]
public sealed class SummarizeTests
{
    static long Jst(int y, int m, int d, int h = 0, int min = 0) => TestTime.Jst(y, m, d, h, min);

    static ActivityEvent Ev(long ts, string kind = SourceKind.Slack) => new(ts, kind);

    static SummarizeOptions Opts(string tz = "Asia/Tokyo", int perMsg = 15) => new(tz, "2026-06", 45, perMsg);

    static int ToMin(string hm)
    {
        var p = hm.Split(':');
        return int.Parse(p[0], System.Globalization.CultureInfo.InvariantCulture) * 60 + int.Parse(p[1], System.Globalization.CultureInfo.InvariantCulture);
    }

    /// <summary>スプレッドシートが再計算する 実働 = 終了 - 開始 - 休憩 と合うこと</summary>
    static void ExpectSpreadsheetConsistency(DaySummary s) => Assert.AreEqual(ToMin(s.End) - ToMin(s.Start), s.WorkMin + s.BreakMin);

    [TestMethod]
    public void 閾値ちょうどの間隔で区切り1秒足りなければ繋げる()
    {
        var b = Jst(2026, 6, 1, 10, 0);
        Assert.AreEqual(2, Summary.Summarize([Ev(b), Ev(b + 3150)], Opts())[0].Sessions);
        Assert.AreEqual(1, Summary.Summarize([Ev(b), Ev(b + 3150 - 1)], Opts())[0].Sessions);
    }

    [TestMethod]
    public void 活動が無ければ空を返す() => Assert.IsEmpty(Summary.Summarize([], Opts()));

    [TestMethod]
    public void 深夜まで働いた日は翌日に割れず24時以降の表記で続く()
    {
        var s = Summary.Summarize([Ev(Jst(2026, 6, 1, 23, 58))], Opts(perMsg: 120))[0];
        Assert.AreEqual("2026-06-01", s.Date);
        Assert.AreEqual("23:28", s.Start);
        Assert.AreEqual("24:28", s.End);
        ExpectSpreadsheetConsistency(s);
    }

    [TestMethod]
    public void 五時より前の活動は前日の稼働に入る()
    {
        var s = Summary.Summarize([Ev(Jst(2026, 6, 1, 22, 0)), Ev(Jst(2026, 6, 2, 1, 0))], Opts())[0];
        Assert.AreEqual("2026-06-01", Summary.Summarize([Ev(Jst(2026, 6, 2, 1, 0))], Opts())[0].Date);
        Assert.AreEqual("2026-06-01", s.Date);
        Assert.AreEqual("21:56", s.Start);
        Assert.AreEqual("25:04", s.End);
        Assert.AreSequenceEqual(new[] { new BreakPeriod("22:04", "24:56") }, s.Breaks);
        ExpectSpreadsheetConsistency(s);
    }

    [TestMethod]
    public void 五時以降なら当日として扱う()
    {
        Assert.AreEqual("2026-06-02", Summary.Summarize([Ev(Jst(2026, 6, 2, 5, 0))], Opts())[0].Date);
        Assert.AreEqual("2026-06-01", Summary.Summarize([Ev(Jst(2026, 6, 2, 4, 59))], Opts())[0].Date);
    }

    [TestMethod]
    public void 境界は変更できる()
    {
        ActivityEvent[] e = [Ev(Jst(2026, 6, 2, 1, 0))];
        Assert.AreEqual("2026-06-02", Summary.Summarize(e, Opts() with { DayStartMinutes = 0 })[0].Date);
        Assert.AreEqual("2026-06-01", Summary.Summarize(e, Opts() with { DayStartMinutes = 4 * 60 })[0].Date);
    }

    [TestMethod]
    public void 稼働日の枠を超えては伸びない()
    {
        var s = Summary.Summarize([Ev(Jst(2026, 6, 2, 4, 50))], Opts(perMsg: 240))[0];
        Assert.AreEqual("2026-06-01", s.Date);
        Assert.AreEqual("28:59", s.End);
        ExpectSpreadsheetConsistency(s);
    }

    [TestMethod]
    public void 同じ瞬間がtzによって別の月に属する()
    {
        var ts = TestTime.Utc(2026, 5, 31, 23, 0);
        Assert.AreEqual("2026-06-01", Summary.Summarize([Ev(ts)], Opts("Asia/Tokyo"))[0].Date);
        Assert.IsEmpty(Summary.Summarize([Ev(ts)], Opts("UTC")));
    }

    [TestMethod]
    public void 休憩を複数挟んでも終了引く開始引く休憩が実働になる()
    {
        var s = Summary.Summarize(
        [
            Ev(Jst(2026, 6, 5, 9, 30)), Ev(Jst(2026, 6, 5, 10, 15)), Ev(Jst(2026, 6, 5, 11, 0)),
            Ev(Jst(2026, 6, 5, 13, 0)), Ev(Jst(2026, 6, 5, 13, 30)),
            Ev(Jst(2026, 6, 5, 15, 0)), Ev(Jst(2026, 6, 5, 15, 20)),
        ], Opts())[0];
        Assert.AreEqual(3, s.Sessions);
        Assert.HasCount(2, s.Breaks);
        ExpectSpreadsheetConsistency(s);
    }

    [TestMethod]
    public void コミット1件は手前に長く取る()
    {
        var at = Jst(2026, 6, 3, 15, 0);
        var slack = Summary.Summarize([Ev(at, SourceKind.Slack)], Opts())[0];
        var github = Summary.Summarize([Ev(at, SourceKind.Github)], Opts())[0];
        Assert.AreEqual(8, slack.WorkMin);
        Assert.AreEqual(49, github.WorkMin);
        Assert.AreEqual("14:56", slack.Start);
        Assert.AreEqual("14:15", github.Start);
        Assert.AreEqual("15:04", github.End);
        ExpectSpreadsheetConsistency(slack);
        ExpectSpreadsheetConsistency(github);
    }

    [TestMethod]
    public void セッションの先頭と末尾のソースでバッファが決まる()
    {
        var s = Summary.Summarize([Ev(Jst(2026, 6, 3, 15, 0), SourceKind.Github), Ev(Jst(2026, 6, 3, 15, 30), SourceKind.Slack)], Opts())[0];
        Assert.AreEqual(1, s.Sessions);
        Assert.AreEqual("14:15", s.Start);
        Assert.AreEqual("15:34", s.End);
        ExpectSpreadsheetConsistency(s);
    }

    [TestMethod]
    public void バッファが長いソースほど休憩に切れにくい()
    {
        var a = Jst(2026, 6, 3, 10, 0);
        Assert.AreEqual(2, Summary.Summarize([Ev(a), Ev(a + 3600)], Opts())[0].Sessions);
        Assert.AreEqual(1, Summary.Summarize([Ev(a), Ev(a + 3600, SourceKind.Github)], Opts())[0].Sessions);
    }

    [TestMethod]
    public void 全ソースにバッファが定義されている()
    {
        foreach (var kind in SourceKind.All)
        {
            var b = Summary.SourceBuffer[kind];
            Assert.IsGreaterThan(0, b.Before);
            Assert.IsGreaterThan(0, b.After);
            Assert.IsGreaterThan(0, Summary.Summarize([Ev(Jst(2026, 6, 3, 12, 0), kind)], Opts())[0].WorkMin);
        }
    }

    static ActivityEvent[] Many() => [.. Enumerable.Range(0, 10).Select(i => new ActivityEvent(Jst(2026, 6, 1, 9 + i, 0), SourceKind.Github, Group: $"repo-{i}"))];

    [TestMethod]
    public void 既定は上限で切り切った数を残す()
    {
        var day = Summary.Summarize(Many(), Opts())[0];
        Assert.HasCount(8, day.Notes);
        Assert.AreEqual(2, day.NotesOmitted);
    }

    [TestMethod]
    public void maxNotesを渡せば全部並ぶ()
    {
        var day = Summary.Summarize(Many(), Opts() with { MaxNotes = int.MaxValue })[0];
        Assert.HasCount(10, day.Notes);
        Assert.AreEqual(0, day.NotesOmitted);
    }

    [TestMethod]
    public void 同数の見出しは名前の順に並ぶ()
    {
        // localeCompare と同じく大文字小文字を区別せずに比べる
        ActivityEvent[] e = [new(Jst(2026, 6, 1, 10), SourceKind.Github, Group: "beta"), new(Jst(2026, 6, 1, 11), SourceKind.Github, Group: "Alpha")];
        Assert.AreSequenceEqual(new[] { "Alpha", "beta" }, Summary.Summarize(e, Opts())[0].Notes.Select(n => n.Name).ToArray());
    }
}

[TestClass]
public sealed class LocaleCompareTests
{
    [TestMethod]
    public void ASCIIはICUと同じく記号_数字_英字の順で大文字小文字は小文字が先()
    {
        string[] names = ["ax", "_x", "billingapi", "billing_api", "B", "b", "9a", "-x", "#x"];
        Assert.AreSequenceEqual(new[] { "_x", "-x", "#x", "9a", "ax", "b", "B", "billing_api", "billingapi" }, names.Order(LocaleCompare.Instance).ToArray());
    }
}
