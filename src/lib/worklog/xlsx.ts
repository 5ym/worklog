import type { DaySummary } from './summarize';
import { addDays, monthBounds, fmtHM } from './dates';
import { notesPlain } from './output';

/**
 * 提出できる形の稼働表を .xlsx で出す。
 *
 * **常駐先に指定のテンプレートが無い人のためのもの。** 指定がある人は3列コピーと
 * 業務内容コピーで貼ればよいが、「適当な形式でいいよ」の現場や直請けのフリーランスは
 * 提出物そのものを自分で用意することになる。CSV を渡して整形させるのでは
 * 「テンプレートを探す」動機が残ってしまう。
 *
 * ## ライブラリを使わず自前で書く
 *
 * .xlsx は「XML ファイル数個を zip に固めたもの」で、この用途に必要なのは
 * ごく一部（1シート・インライン文字列・罫線）だけ。zip は**無圧縮（stored）**で
 * 作れば deflate も要らず、依存ゼロ・全行テスト可能で書ける。
 * exceljs などを足すと、この1機能のためにイメージが数MB太る。
 *
 * ## 値はぜんぶ文字列で入れる
 *
 * 時刻をシリアル値にすると Excel 側の書式設定と表示形式の解釈が絡んで
 * 「9:54 が 0.4125 に見える」型の事故が起きうる。この表は**提出して読むためのもの**で
 * 再計算はしないので、画面と同じ文字列をそのまま置き、合計行はこちらで計算して入れる。
 */

// ---------- CRC-32 (zip のエントリごとに必須) ----------

const CRC_TABLE = (() => {
	const t = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		t[n] = c >>> 0;
	}
	return t;
})();

export function crc32(bytes: Uint8Array): number {
	let c = 0xffffffff;
	for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}

// ---------- 無圧縮 zip ----------

/** 日時は固定値にする（同じ入力からは同じバイト列が出る。テストと差分の安定のため）。 */
const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1; // 2026-01-01
const DOS_TIME = 0;

function le16(n: number): number[] {
	return [n & 0xff, (n >> 8) & 0xff];
}

function le32(n: number): number[] {
	return [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];
}

/** ファイル名は ASCII のみ（OOXML の部品名は固定なのでこれで足りる）。 */
export function zipStored(files: { name: string; data: Uint8Array }[]): Uint8Array {
	const chunks: number[] = [];
	const central: number[] = [];

	for (const f of files) {
		const name = [...f.name].map((ch) => ch.charCodeAt(0));
		const crc = crc32(f.data);
		const offset = chunks.length;

		// local file header
		chunks.push(
			...le32(0x04034b50),
			...le16(20), // version needed
			...le16(0), // flags
			...le16(0), // method: stored
			...le16(DOS_TIME),
			...le16(DOS_DATE),
			...le32(crc),
			...le32(f.data.length),
			...le32(f.data.length),
			...le16(name.length),
			...le16(0), // extra len
			...name
		);
		for (const b of f.data) chunks.push(b);

		// central directory entry
		central.push(
			...le32(0x02014b50),
			...le16(20), // version made by
			...le16(20),
			...le16(0),
			...le16(0),
			...le16(DOS_TIME),
			...le16(DOS_DATE),
			...le32(crc),
			...le32(f.data.length),
			...le32(f.data.length),
			...le16(name.length),
			...le16(0), // extra
			...le16(0), // comment
			...le16(0), // disk
			...le16(0), // internal attrs
			...le32(0), // external attrs
			...le32(offset),
			...name
		);
	}

	const centralOffset = chunks.length;
	chunks.push(...central);
	chunks.push(
		...le32(0x06054b50),
		...le16(0),
		...le16(0),
		...le16(files.length),
		...le16(files.length),
		...le32(central.length),
		...le32(centralOffset),
		...le16(0)
	);

	return new Uint8Array(chunks);
}

// ---------- シートの組み立て ----------

const esc = (s: string): string =>
	s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** セル。style は styles.xml の cellXfs のインデックス。 */
function cell(ref: string, style: number, text: string): string {
	if (!text) return `<c r="${ref}" s="${style}"/>`;
	return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${esc(text)}</t></is></c>`;
}

const COLS = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];
const DOW = ['日', '月', '火', '水', '木', '金', '土'];

/** 曜日。日付文字列を UTC として解釈すれば時差の影響を受けない。 */
const dowOf = (date: string): number => new Date(`${date}T00:00:00Z`).getUTCDay();

// cellXfs のインデックス（styles.xml と対で保守する）
const S = {
	title: 1,
	label: 0,
	header: 2,
	center: 3,
	notes: 4,
	total: 5,
	centerWeekend: 6,
	notesWeekend: 7
} as const;

const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="3">
<font><sz val="11"/><name val="游ゴシック"/></font>
<font><b/><sz val="11"/><name val="游ゴシック"/></font>
<font><b/><sz val="14"/><name val="游ゴシック"/></font>
</fonts>
<fills count="4">
<fill><patternFill patternType="none"/></fill>
<fill><patternFill patternType="gray125"/></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFE7E6E6"/></patternFill></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFF5F5F5"/></patternFill></fill>
</fills>
<borders count="2">
<border><left/><right/><top/><bottom/><diagonal/></border>
<border><left style="thin"/><right style="thin"/><top style="thin"/><bottom style="thin"/><diagonal/></border>
</borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="8">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
<xf numFmtId="0" fontId="2" fillId="0" borderId="0"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf>
<xf numFmtId="0" fontId="1" fillId="0" borderId="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
<xf numFmtId="0" fontId="0" fillId="3" borderId="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
<xf numFmtId="0" fontId="0" fillId="3" borderId="1" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf>
</cellXfs>
<cellStyles count="1"><cellStyle name="標準" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>
`;

function sheetXml(summaries: DaySummary[], month: string): string {
	const byDate = new Map(summaries.map((s) => [s.date, s] as const));
	const { start, end } = monthBounds(month);
	const [y, m] = month.split('-').map(Number);

	const rows: string[] = [];
	let r = 1;
	const row = (cells: string, opts = '') => rows.push(`<row r="${r++}"${opts}>${cells}</row>`);

	row(cell(`A${r}`, S.title, `稼働表（${y}年${m}月）`));
	row(cell(`A${r}`, S.label, '氏名：'));
	r++; // 空行

	const header = ['日付', '曜日', '開始', '終了', '休憩', '実働', '業務内容'];
	row(header.map((h, i) => cell(`${COLS[i]}${r}`, S.header, h)).join(''));

	let totalBreak = 0;
	let totalWork = 0;

	for (let date = start; date <= end; date = addDays(date, 1)) {
		const s = byDate.get(date);
		const dow = dowOf(date);
		const weekend = dow === 0 || dow === 6;
		const c = weekend ? S.centerWeekend : S.center;
		const n = weekend ? S.notesWeekend : S.notes;
		const day = Number(date.slice(8));

		const notes = s ? notesPlain(s) : '';
		const values = [
			`${m}/${day}`,
			DOW[dow],
			s?.start ?? '',
			s?.end ?? '',
			s ? fmtHM(s.breakMin) : '',
			s ? fmtHM(s.workMin) : '',
			notes
		];
		totalBreak += s?.breakMin ?? 0;
		totalWork += s?.workMin ?? 0;

		// 折り返しのある行は高さを行数に合わせる（Excel は開いたときに自動調整してくれない）
		const lines = notes ? notes.split('\n').length : 1;
		const opts = lines > 1 ? ` ht="${lines * 14 + 4}" customHeight="1"` : '';
		row(values.map((v, i) => cell(`${COLS[i]}${r}`, i === 6 ? n : c, v)).join(''), opts);
	}

	const totals = ['合計', '', '', '', fmtHM(totalBreak), fmtHM(totalWork), ''];
	row(totals.map((v, i) => cell(`${COLS[i]}${r}`, S.total, v)).join(''));

	const widths = [7, 5, 7.5, 7.5, 7.5, 7.5, 70];
	const cols = widths
		.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
		.join('');

	return (
		`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
		`<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
		`<cols>${cols}</cols><sheetData>${rows.join('')}</sheetData></worksheet>`
	);
}

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>
`;

const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>
`;

const WORKBOOK = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets><sheet name="稼働表" sheetId="1" r:id="rId1"/></sheets>
</workbook>
`;

const WORKBOOK_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>
`;

/** 稼働表1か月分の .xlsx。 */
export function timesheetXlsx(summaries: DaySummary[], month: string): Uint8Array {
	const enc = new TextEncoder();
	return zipStored([
		{ name: '[Content_Types].xml', data: enc.encode(CONTENT_TYPES) },
		{ name: '_rels/.rels', data: enc.encode(ROOT_RELS) },
		{ name: 'xl/workbook.xml', data: enc.encode(WORKBOOK) },
		{ name: 'xl/_rels/workbook.xml.rels', data: enc.encode(WORKBOOK_RELS) },
		{ name: 'xl/styles.xml', data: enc.encode(STYLES_XML) },
		{ name: 'xl/worksheets/sheet1.xml', data: enc.encode(sheetXml(summaries, month)) }
	]);
}
