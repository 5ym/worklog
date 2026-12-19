using Worklog.Logic;

namespace Worklog.Tests.Logic;

/// <summary>nippou.test.ts を写したもの</summary>
[TestClass]
public sealed class NippouTests
{
    static DaySummary Day(DayNote[]? notes = null, int omitted = 0) =>
        new("2026-06-17", "9:12", "23:58", [new("12:08", "13:08")], 60, 800, 12, 2, notes ?? [], omitted);

    [TestMethod]
    public void 暦日の曜日を返す()
    {
        Assert.AreEqual("水", Nippou.WeekdayLabel("2026-06-17"));
        Assert.AreEqual("日", Nippou.WeekdayLabel("2026-06-21"));
    }

    [TestMethod]
    public void 稼働の行とやったことの箇条書きを並べる()
    {
        var text = Nippou.FormatNippou(Day([new("billing-api: 締め処理のリトライを追加", 3, SourceKind.Github), new("#proj-billing", 7, SourceKind.Slack)]));
        Assert.StartsWith("2026-06-17（水）\n", text);
        Assert.Contains("■ 稼働\n9:12〜23:58（休憩 1:00、実働 13:20）", text);
        Assert.Contains("■ やったこと\n・GitHub billing-api: 締め処理のリトライを追加\n・Slack #proj-billing\n", text);
    }

    [TestMethod]
    public void 件数は出さない()
    {
        var text = Nippou.FormatNippou(Day([new("#general", 20, SourceKind.Slack)]));
        Assert.Contains("・Slack #general\n", text);
        Assert.DoesNotContain("20件", text);
        Assert.DoesNotContain("(20)", text);
    }

    [TestMethod]
    public void 材料が無い日もやったことの空の箇条書きを残す() => Assert.Contains("■ やったこと\n・\n", Nippou.FormatNippou(Day()));

    [TestMethod]
    public void 明日やることと所感は空欄のまま() => Assert.Contains("■ 明日やること\n・\n\n■ 所感\n・\n", Nippou.FormatNippou(Day()));

    [TestMethod]
    public void 上限で切った分はほかn件として残す() =>
        Assert.Contains("・Jira PROJ-1\n・ほか3件\n", Nippou.FormatNippou(Day([new("PROJ-1", 1, SourceKind.Jira)], 3)));
}
