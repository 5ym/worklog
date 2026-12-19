using System.Globalization;
using System.Text;

namespace Worklog.Logic;

/// <summary>
/// 提出できる形の稼働表 (.xlsx、xlsx.ts)。依存を足さず自前で書く: XML 数個を無圧縮 (stored) の zip に固める。
/// 値は全部文字列で入れる (シリアル値にすると Excel の書式の解釈が絡む)。同じ入力からは同じバイト列が出る
/// </summary>
public static class Xlsx
{
    static readonly uint[] CrcTable = BuildCrcTable();

    static uint[] BuildCrcTable()
    {
        var t = new uint[256];
        for (uint n = 0; n < 256; n++)
        {
            var c = n;
            for (var k = 0; k < 8; k++) c = (c & 1) != 0 ? 0xedb88320 ^ (c >> 1) : c >> 1;
            t[n] = c;
        }
        return t;
    }

    public static uint Crc32(ReadOnlySpan<byte> bytes)
    {
        var c = 0xffffffffu;
        foreach (var b in bytes) c = CrcTable[(c ^ b) & 0xff] ^ (c >> 8);
        return c ^ 0xffffffff;
    }

    // 日時は固定 (2026-01-01 0:00)。同じ入力から同じバイト列を出すため
    const ushort DosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;
    const ushort DosTime = 0;

    /// <summary>無圧縮の zip。ファイル名は ASCII だけ (OOXML の部品名は固定)</summary>
    public static byte[] ZipStored(IReadOnlyList<(string Name, byte[] Data)> files)
    {
        var body = new MemoryStream();
        var central = new MemoryStream();
        using var w = new BinaryWriter(body);
        using var cw = new BinaryWriter(central);

        foreach (var (name, data) in files)
        {
            var n = Encoding.Latin1.GetBytes(name);
            var crc = Crc32(data);
            var offset = (uint)body.Length;

            w.Write(0x04034b50u);
            w.Write((ushort)20); // version needed
            w.Write((ushort)0); // flags
            w.Write((ushort)0); // method: stored
            w.Write(DosTime);
            w.Write(DosDate);
            w.Write(crc);
            w.Write((uint)data.Length);
            w.Write((uint)data.Length);
            w.Write((ushort)n.Length);
            w.Write((ushort)0); // extra
            w.Write(n);
            w.Write(data);

            cw.Write(0x02014b50u);
            cw.Write((ushort)20); // version made by
            cw.Write((ushort)20);
            cw.Write((ushort)0);
            cw.Write((ushort)0);
            cw.Write(DosTime);
            cw.Write(DosDate);
            cw.Write(crc);
            cw.Write((uint)data.Length);
            cw.Write((uint)data.Length);
            cw.Write((ushort)n.Length);
            cw.Write((ushort)0); // extra
            cw.Write((ushort)0); // comment
            cw.Write((ushort)0); // disk
            cw.Write((ushort)0); // internal attrs
            cw.Write(0u); // external attrs
            cw.Write(offset);
            cw.Write(n);
        }

        w.Flush();
        cw.Flush();
        var centralOffset = (uint)body.Length;
        w.Write(central.ToArray());
        w.Write(0x06054b50u);
        w.Write((ushort)0);
        w.Write((ushort)0);
        w.Write((ushort)files.Count);
        w.Write((ushort)files.Count);
        w.Write((uint)central.Length);
        w.Write(centralOffset);
        w.Write((ushort)0);
        w.Flush();
        return body.ToArray();
    }

    static string Esc(string s) => s.Replace("&", "&amp;", StringComparison.Ordinal).Replace("<", "&lt;", StringComparison.Ordinal).Replace(">", "&gt;", StringComparison.Ordinal);

    /// <summary>セル。style は styles.xml の cellXfs の番号</summary>
    static string Cell(string reference, int style, string text) =>
        text.Length == 0
            ? $"<c r=\"{reference}\" s=\"{style}\"/>"
            : $"<c r=\"{reference}\" s=\"{style}\" t=\"inlineStr\"><is><t xml:space=\"preserve\">{Esc(text)}</t></is></c>";

    static readonly string[] Cols = ["A", "B", "C", "D", "E", "F", "G"];
    static readonly string[] Dow = ["日", "月", "火", "水", "木", "金", "土"];

    // cellXfs の番号 (StylesXml と対で保守する)
    const int STitle = 1, SLabel = 0, SHeader = 2, SCenter = 3, SNotes = 4, STotal = 5, SCenterWeekend = 6, SNotesWeekend = 7;

    static string SheetXml(IReadOnlyList<DaySummary> summaries, string month)
    {
        var byDate = new Dictionary<string, DaySummary>(StringComparer.Ordinal);
        foreach (var s in summaries) byDate[s.Date] = s;
        var (start, end) = Dates.MonthBounds(month);
        var y = int.Parse(month.AsSpan(0, 4), CultureInfo.InvariantCulture);
        var m = int.Parse(month.AsSpan(5, 2), CultureInfo.InvariantCulture);

        var rows = new StringBuilder();
        var r = 1;
        void Row(string cells, string opts = "") => rows.Append(CultureInfo.InvariantCulture, $"<row r=\"{r++}\"{opts}>{cells}</row>");

        Row(Cell($"A{r}", STitle, $"稼働表（{y}年{m}月）"));
        Row(Cell($"A{r}", SLabel, "氏名："));
        r++; // 空行

        string[] header = ["日付", "曜日", "開始", "終了", "休憩", "実働", "業務内容"];
        Row(string.Concat(header.Select((h, i) => Cell($"{Cols[i]}{r}", SHeader, h))));

        var totalBreak = 0;
        var totalWork = 0;
        for (var date = start; string.CompareOrdinal(date, end) <= 0; date = Dates.AddDays(date, 1))
        {
            var s = byDate.GetValueOrDefault(date);
            var dow = Overtime.DayOfWeek(date);
            var weekend = dow is 0 or 6;
            var c = weekend ? SCenterWeekend : SCenter;
            var n = weekend ? SNotesWeekend : SNotes;
            var day = int.Parse(date.AsSpan(8), CultureInfo.InvariantCulture);
            var notes = s is not null ? Output.NotesPlain(s) : "";
            string[] values =
            [
                $"{m}/{day}", Dow[dow], s?.Start ?? "", s?.End ?? "",
                s is not null ? Dates.FmtHM(s.BreakMin) : "", s is not null ? Dates.FmtHM(s.WorkMin) : "", notes,
            ];
            totalBreak += s?.BreakMin ?? 0;
            totalWork += s?.WorkMin ?? 0;

            // 折り返しのある行は高さを行数に合わせる (Excel は開いたときに合わせてくれない)
            var lines = notes.Length > 0 ? notes.Split('\n').Length : 1;
            var opts = lines > 1 ? $" ht=\"{lines * 14 + 4}\" customHeight=\"1\"" : "";
            Row(string.Concat(values.Select((v, i) => Cell($"{Cols[i]}{r}", i == 6 ? n : c, v))), opts);
        }

        string[] totals = ["合計", "", "", "", Dates.FmtHM(totalBreak), Dates.FmtHM(totalWork), ""];
        Row(string.Concat(totals.Select((v, i) => Cell($"{Cols[i]}{r}", STotal, v))));

        string[] widths = ["7", "5", "7.5", "7.5", "7.5", "7.5", "70"];
        var cols = string.Concat(widths.Select((w, i) => $"<col min=\"{i + 1}\" max=\"{i + 1}\" width=\"{w}\" customWidth=\"1\"/>"));

        return "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n"
            + "<worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\">"
            + $"<cols>{cols}</cols><sheetData>{rows}</sheetData></worksheet>";
    }

    /// <summary>稼働表 1 か月分の .xlsx</summary>
    public static byte[] TimesheetXlsx(IReadOnlyList<DaySummary> summaries, string month)
    {
        static byte[] U(string s) => Encoding.UTF8.GetBytes(s);
        return ZipStored([
            ("[Content_Types].xml", U(ContentTypes)),
            ("_rels/.rels", U(RootRels)),
            ("xl/workbook.xml", U(Workbook)),
            ("xl/_rels/workbook.xml.rels", U(WorkbookRels)),
            ("xl/styles.xml", U(StylesXml)),
            ("xl/worksheets/sheet1.xml", U(SheetXml(summaries, month))),
        ]);
    }

    const string StylesXml =
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n" +
        "<styleSheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\">\n" +
        "<fonts count=\"3\">\n" +
        "<font><sz val=\"11\"/><name val=\"游ゴシック\"/></font>\n" +
        "<font><b/><sz val=\"11\"/><name val=\"游ゴシック\"/></font>\n" +
        "<font><b/><sz val=\"14\"/><name val=\"游ゴシック\"/></font>\n" +
        "</fonts>\n" +
        "<fills count=\"4\">\n" +
        "<fill><patternFill patternType=\"none\"/></fill>\n" +
        "<fill><patternFill patternType=\"gray125\"/></fill>\n" +
        "<fill><patternFill patternType=\"solid\"><fgColor rgb=\"FFE7E6E6\"/></patternFill></fill>\n" +
        "<fill><patternFill patternType=\"solid\"><fgColor rgb=\"FFF5F5F5\"/></patternFill></fill>\n" +
        "</fills>\n" +
        "<borders count=\"2\">\n" +
        "<border><left/><right/><top/><bottom/><diagonal/></border>\n" +
        "<border><left style=\"thin\"/><right style=\"thin\"/><top style=\"thin\"/><bottom style=\"thin\"/><diagonal/></border>\n" +
        "</borders>\n" +
        "<cellStyleXfs count=\"1\"><xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\"/></cellStyleXfs>\n" +
        "<cellXfs count=\"8\">\n" +
        "<xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\"/>\n" +
        "<xf numFmtId=\"0\" fontId=\"2\" fillId=\"0\" borderId=\"0\"/>\n" +
        "<xf numFmtId=\"0\" fontId=\"1\" fillId=\"2\" borderId=\"1\" applyAlignment=\"1\"><alignment horizontal=\"center\" vertical=\"center\"/></xf>\n" +
        "<xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"1\" applyAlignment=\"1\"><alignment horizontal=\"center\" vertical=\"center\"/></xf>\n" +
        "<xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"1\" applyAlignment=\"1\"><alignment wrapText=\"1\" vertical=\"top\"/></xf>\n" +
        "<xf numFmtId=\"0\" fontId=\"1\" fillId=\"0\" borderId=\"1\" applyAlignment=\"1\"><alignment horizontal=\"center\" vertical=\"center\"/></xf>\n" +
        "<xf numFmtId=\"0\" fontId=\"0\" fillId=\"3\" borderId=\"1\" applyAlignment=\"1\"><alignment horizontal=\"center\" vertical=\"center\"/></xf>\n" +
        "<xf numFmtId=\"0\" fontId=\"0\" fillId=\"3\" borderId=\"1\" applyAlignment=\"1\"><alignment wrapText=\"1\" vertical=\"top\"/></xf>\n" +
        "</cellXfs>\n" +
        "<cellStyles count=\"1\"><cellStyle name=\"標準\" xfId=\"0\" builtinId=\"0\"/></cellStyles>\n" +
        "</styleSheet>\n";

    const string ContentTypes =
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n" +
        "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">\n" +
        "<Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>\n" +
        "<Default Extension=\"xml\" ContentType=\"application/xml\"/>\n" +
        "<Override PartName=\"/xl/workbook.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml\"/>\n" +
        "<Override PartName=\"/xl/worksheets/sheet1.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml\"/>\n" +
        "<Override PartName=\"/xl/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml\"/>\n" +
        "</Types>\n";

    const string RootRels =
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n" +
        "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">\n" +
        "<Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"xl/workbook.xml\"/>\n" +
        "</Relationships>\n";

    const string Workbook =
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n" +
        "<workbook xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\">\n" +
        "<sheets><sheet name=\"稼働表\" sheetId=\"1\" r:id=\"rId1\"/></sheets>\n" +
        "</workbook>\n";

    const string WorkbookRels =
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n" +
        "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">\n" +
        "<Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet\" Target=\"worksheets/sheet1.xml\"/>\n" +
        "<Relationship Id=\"rId2\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/>\n" +
        "</Relationships>\n";
}
