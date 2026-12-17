import { describe, expect, it } from 'bun:test';
import { crc32, timesheetXlsx, zipStored } from './xlsx';
import type { DaySummary } from './summarize';

const day = (over: Partial<DaySummary> = {}): DaySummary => ({
	date: '2026-07-01',
	start: '9:54',
	end: '21:33',
	breaks: [{ from: '12:14', to: '14:10' }],
	breakMin: 303,
	workMin: 396,
	count: 21,
	sessions: 5,
	notes: [
		{ name: 'UZone', count: 7, kind: 'github' },
		{ name: '#uzone開発-データ班', count: 5, kind: 'slack' }
	],
	notesOmitted: 0,
	...over
});

/** 無圧縮 zip なので、中身の XML はバイト列にそのまま現れる。 */
const containsUtf8 = (bytes: Uint8Array, text: string): boolean =>
	Buffer.from(bytes).includes(Buffer.from(text, 'utf-8'));

describe('crc32', () => {
	it('既知のベクタに一致する（zip の必須フィールドなので実装を固定する）', () => {
		expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
		expect(crc32(new Uint8Array(0))).toBe(0);
	});
});

describe('zipStored', () => {
	it('zip の署名で始まり、終端レコードで終わる', () => {
		const zip = zipStored([{ name: 'a.txt', data: new TextEncoder().encode('hello') }]);

		// PK\x03\x04 (local header) / PK\x05\x06 (end of central directory)
		expect([...zip.slice(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
		const tail = zip.slice(zip.length - 22, zip.length - 18);
		expect([...tail]).toEqual([0x50, 0x4b, 0x05, 0x06]);
	});

	it('同じ入力からは同じバイト列が出る（日時を固定しているため）', () => {
		const files = [{ name: 'a.txt', data: new TextEncoder().encode('hello') }];

		expect(zipStored(files)).toEqual(zipStored(files));
	});
});

describe('稼働表の Excel 出力', () => {
	it('必須の部品が全部入っている', () => {
		const xlsx = timesheetXlsx([day()], '2026-07');

		for (const part of [
			'[Content_Types].xml',
			'_rels/.rels',
			'xl/workbook.xml',
			'xl/styles.xml',
			'xl/worksheets/sheet1.xml'
		]) {
			expect(containsUtf8(xlsx, part)).toBe(true);
		}
	});

	it('タイトル・時刻・月の全日分・合計が入る', () => {
		const xlsx = timesheetXlsx([day()], '2026-07');

		expect(containsUtf8(xlsx, '稼働表（2026年7月）')).toBe(true);
		expect(containsUtf8(xlsx, '9:54')).toBe(true);
		expect(containsUtf8(xlsx, '21:33')).toBe(true);
		// 活動の無い日も行がある（7/31 まで）
		expect(containsUtf8(xlsx, '7/31')).toBe(true);
		// 合計行（1日分なのでその日の値がそのまま合計になる）
		expect(containsUtf8(xlsx, '合計')).toBe(true);
		expect(containsUtf8(xlsx, '6:36')).toBe(true); // 実働 396分
	});

	it('業務内容がソース名つきの箇条書きで入る', () => {
		const xlsx = timesheetXlsx([day()], '2026-07');

		expect(containsUtf8(xlsx, '・GitHub UZone\n・Slack #uzone開発-データ班')).toBe(true);
	});

	it('XML を壊す文字をエスケープする', () => {
		const notes = [{ name: 'A&B <調査>', count: 1, kind: 'github' as const }];
		const xlsx = timesheetXlsx([day({ notes })], '2026-07');

		expect(containsUtf8(xlsx, 'A&amp;B &lt;調査&gt;')).toBe(true);
		expect(containsUtf8(xlsx, 'A&B')).toBe(false);
	});
});
