using System.Text;
using Worklog.Logic;

namespace Worklog.Tests.Logic;

/// <summary>xlsx.test.ts を写したもの</summary>
[TestClass]
public sealed class XlsxTests
{
    static DaySummary Day(DayNote[]? notes = null) =>
        new("2026-07-01", "9:54", "21:33", [new("12:14", "14:10")], 303, 396, 21, 5,
            notes ?? [new("UZone", 7, SourceKind.Github), new("#uzone開発-データ班", 5, SourceKind.Slack)], 0);

    /// <summary>無圧縮 zip なので、中の XML はバイト列にそのまま現れる</summary>
    static bool ContainsUtf8(byte[] bytes, string text) => bytes.AsSpan().IndexOf(Encoding.UTF8.GetBytes(text)) >= 0;

    [TestMethod]
    public void crc32は既知のベクタに一致する()
    {
        Assert.AreEqual(0xcbf43926u, Xlsx.Crc32("123456789"u8));
        Assert.AreEqual(0u, Xlsx.Crc32([]));
    }

    [TestMethod]
    public void zipの署名で始まり終端レコードで終わる()
    {
        var zip = Xlsx.ZipStored([("a.txt", "hello"u8.ToArray())]);
        Assert.AreSequenceEqual(new byte[] { 0x50, 0x4b, 0x03, 0x04 }, zip[..4]);
        Assert.AreSequenceEqual(new byte[] { 0x50, 0x4b, 0x05, 0x06 }, zip[^22..^18]);
    }

    [TestMethod]
    public void 同じ入力からは同じバイト列が出る()
    {
        (string, byte[])[] files = [("a.txt", "hello"u8.ToArray())];
        Assert.AreSequenceEqual(Xlsx.ZipStored(files), Xlsx.ZipStored(files));
    }

    [TestMethod]
    public void 必須の部品が全部入っている()
    {
        var xlsx = Xlsx.TimesheetXlsx([Day()], "2026-07");
        foreach (var part in new[] { "[Content_Types].xml", "_rels/.rels", "xl/workbook.xml", "xl/styles.xml", "xl/worksheets/sheet1.xml" })
            Assert.IsTrue(ContainsUtf8(xlsx, part), part);
    }

    [TestMethod]
    public void タイトル時刻月の全日分合計が入る()
    {
        var xlsx = Xlsx.TimesheetXlsx([Day()], "2026-07");
        foreach (var text in new[] { "稼働表（2026年7月）", "9:54", "21:33", "7/31", "合計", "6:36" })
            Assert.IsTrue(ContainsUtf8(xlsx, text), text);
    }

    [TestMethod]
    public void 業務内容がソース名つきの箇条書きで入る() =>
        Assert.IsTrue(ContainsUtf8(Xlsx.TimesheetXlsx([Day()], "2026-07"), "・GitHub UZone\n・Slack #uzone開発-データ班"));

    [TestMethod]
    public void XMLを壊す文字をエスケープする()
    {
        var xlsx = Xlsx.TimesheetXlsx([Day([new("A&B <調査>", 1, SourceKind.Github)])], "2026-07");
        Assert.IsTrue(ContainsUtf8(xlsx, "A&amp;B &lt;調査&gt;"));
        Assert.IsFalse(ContainsUtf8(xlsx, "A&B"));
    }
}
