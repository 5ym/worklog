using Worklog.Logic;

namespace Worklog.Tests.Logic;

/// <summary>output.test.ts を写したもの (E2E から作れない入力)</summary>
[TestClass]
public sealed class OutputTests
{
    static DaySummary Day(string date = "2026-06-01", BreakPeriod[]? breaks = null, DayNote[]? notes = null, int omitted = 0) =>
        new(date, "9:53", "18:08", breaks ?? [new("12:08", "12:53")], 45, 450, 12, 2, notes ?? [], omitted);

    /// <summary>末尾の改行だけを落とす (空行が "\t\t" なので TrimEnd は使えない)</summary>
    static string[] Rows(string text) => text.Split('\n')[..^1];

    /// <summary>引用符の外の改行だけで行を分ける (スプレッドシートの貼り付けと同じ見方)</summary>
    static List<string> TsvRows(string text)
    {
        var output = new List<string>();
        var cur = new System.Text.StringBuilder();
        var quoted = false;
        foreach (var ch in text)
        {
            if (ch == '"') quoted = !quoted;
            else if (ch == '\n' && !quoted)
            {
                output.Add(cur.ToString());
                cur.Clear();
                continue;
            }
            cur.Append(ch);
        }
        return output;
    }

    [TestMethod]
    public void カンマと引用符をエスケープする() =>
        Assert.Contains("\"a,b-c\"\"d\"", Output.ToCsv([Day(breaks: [new("a,b", "c\"d")])]));

    [TestMethod]
    public void 稼働が無くても合計行だけは出す()
    {
        var r = Rows(Output.ToCsv([]));
        Assert.HasCount(2, r);
        Assert.AreEqual("合計,,,0,0:00,0:00,0,,", r[1]);
    }

    [TestMethod]
    public void 内訳を渡すと列が増える()
    {
        var days = new[] { Day() };
        var csv = Output.ToCsv(days, Overtime.ComputeOvertime(days, WorkRules.Default));
        Assert.StartsWith("日付,稼働開始,稼働終了,休憩回数,休憩合計,実働時間,イベント数,作業の材料,休憩時間帯,所定内,法内残業,法定時間外,深夜,法定休日\n", csv);
        Assert.Contains("2026-06-01,9:53,18:08,1,0:45,7:30,12,,12:08-12:53,7:30,0:00,0:00,0:00,0:00\n", csv);
    }

    [TestMethod]
    public void 行数が月の日数と一致する()
    {
        Assert.HasCount(28, Rows(Output.ToPasteTsv([], "2026-02")));
        Assert.HasCount(29, Rows(Output.ToPasteTsv([], "2028-02")));
        Assert.HasCount(31, Rows(Output.ToPasteTsv([], "2026-07")));
    }

    [TestMethod]
    public void 対象月以外の稼働を混ぜない()
    {
        var r = Rows(Output.ToPasteTsv([Day("2026-05-10")], "2026-06"));
        Assert.HasCount(30, r);
        Assert.IsTrue(r.All(l => l == "\t\t"));
    }

    static readonly DayNote[] Notes = [new("org/billing-api", 7, SourceKind.Github), new("#dev-team", 3, SourceKind.Slack)];

    [TestMethod]
    public void 複数行のセルでも行の位置が3列版と揃う()
    {
        DaySummary[] s = [Day("2026-06-03", notes: Notes)];
        Assert.HasCount(Rows(Output.ToPasteTsv(s, "2026-06")).Length, TsvRows(Output.ToNotesTsv(s, "2026-06")));
    }

    [TestMethod]
    public void 一セルの中で箇条書きにする() =>
        Assert.AreEqual("\"・GitHub org/billing-api\n・Slack #dev-team\"", TsvRows(Output.ToNotesTsv([Day(notes: Notes)], "2026-06"))[0]);

    [TestMethod]
    public void 一件だけなら囲まない() =>
        Assert.AreEqual("・Slack A", TsvRows(Output.ToNotesTsv([Day(notes: [new("A", 1, SourceKind.Slack)])], "2026-06"))[0]);

    [TestMethod]
    public void 切り捨てた分は件数で残す() =>
        Assert.AreEqual("\"・Slack A\n・ほか4件\"", TsvRows(Output.ToNotesTsv([Day(notes: [new("A", 1, SourceKind.Slack)], omitted: 4)], "2026-06"))[0]);

    [TestMethod]
    public void 見出しの中の引用符タブ改行がセルを壊さない() =>
        Assert.AreEqual("\"・GitHub fix: \"\"引用符\"\" と 改行\"", TsvRows(Output.ToNotesTsv([Day(notes: [new("fix: \"引用符\"\tと\n改行", 1, SourceKind.Github)])], "2026-06"))[0]);
}
