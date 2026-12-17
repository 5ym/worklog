import { summarize, type ActivityEvent, type DaySummary, type NoteLevel } from './summarize';
import { DEFAULT_BREAK_MINUTES, DEFAULT_PER_MSG_MINUTES, DEFAULT_TZ } from './entitlement';

/**
 * ログイン前に見せるサンプルの稼働表。
 *
 * **本番と同じ summarize を通す。** 表示用に数字を手で書くと、実物と違うものを
 * 見せることになりかねない。ここで作るのは架空の「活動イベント」だけで、
 * 開始・終了・休憩・実働の計算は本番とまったく同じ経路を通る。
 *
 * 繋ぐ前に成果物を見せるのが目的。いまの導線は「トークンを渡すまで何も見えない」形で、
 * 一番重い作業を価値が分かる前に要求している。
 */

/** 架空の月。実在の月にすると「その月のデータ」と誤解されうるので固定値にする。 */
const SAMPLE_MONTH = '2026-06';

const jst = (day: number, h: number, m: number) =>
	Date.UTC(2026, 5, day, h - 9, m) / 1000;

interface Spec {
	day: number;
	kind: ActivityEvent['kind'];
	label: string;
	group: string;
	/** [時, 分] の並び */
	at: [number, number][];
}

/**
 * ありそうな3日分。**イベントの密度を実際の働き方に寄せてある。**
 * まばらにすると「休憩9時間」のような行が出て、サンプルとして嘘になる
 * （実データでも、活動が散発的な日は同じ形になる）。
 *
 * 3日目は日をまたぐ日にしてある。暦日で切らず1行として出るのは他に無い挙動なので、
 * サンプルで見せる価値がある。
 */
const SPECS: Spec[] = [
	// 1日目: 定時に近い日
	{
		day: 1,
		kind: 'slack',
		label: '#dev-team',
		group: '#dev-team',
		at: [
			[9, 5],
			[9, 42],
			[10, 25],
			[11, 10],
			[11, 48],
			[13, 15],
			[13, 58],
			[14, 40],
			[15, 25],
			[16, 10],
			[17, 0],
			[18, 5]
		]
	},
	{
		day: 1,
		kind: 'github',
		label: 'billing-api: 請求書PDFの明細を修正',
		group: 'billing-api',
		at: [
			[11, 40],
			[15, 50],
			[18, 0]
		]
	},
	// 2日目: 少し遅め
	{
		day: 2,
		kind: 'slack',
		label: '#dev-team',
		group: '#dev-team',
		at: [
			[10, 2],
			[10, 45],
			[11, 30],
			[12, 5],
			[13, 30],
			[14, 15],
			[15, 0],
			[15, 45],
			[16, 30],
			[17, 20],
			[18, 10],
			[19, 5]
		]
	},
	{
		day: 2,
		kind: 'jira',
		label: 'BIL-482: 明細の丸め誤差',
		// チケット系は**課題**が作業の単位。プロジェクト名（請求システム）は粗すぎる
		group: '明細の丸め誤差',
		at: [
			[10, 30],
			[14, 50],
			[18, 40]
		]
	},
	// 2日目はチケットと修正が並ぶ日にしてある。日報の見本に使う日で、
	// 「やったこと」が3〜4行並ぶと箇条書きになる様子が伝わる
	{
		day: 2,
		kind: 'jira',
		label: 'BIL-479: 消費税の端数表示',
		group: '消費税の端数表示',
		at: [
			[11, 15],
			[16, 20]
		]
	},
	{
		day: 2,
		kind: 'github',
		label: 'billing-api: 丸め処理をテストで固定',
		group: 'billing-api',
		at: [
			[13, 5],
			[17, 40]
		]
	},
	// 3日目: 締めで日をまたぐ日
	{
		day: 3,
		kind: 'slack',
		label: '#dev-team',
		group: '#dev-team',
		at: [
			[9, 35],
			[10, 20],
			[11, 5],
			[11, 50],
			[13, 20],
			[14, 5],
			[14, 50],
			[15, 40],
			[16, 25],
			[17, 10],
			[18, 0],
			[19, 30],
			[20, 15],
			[21, 0],
			[21, 50]
		]
	},
	{
		day: 3,
		kind: 'github',
		label: 'billing-api: 締め処理のリトライを追加',
		group: 'billing-api',
		at: [
			[22, 40],
			[23, 30],
			[24, 20]
		]
	}
];

/**
 * サンプルの稼働表。表示のロジックは本番と同じものを通る。
 * noteLevel は本番の表と同じ意味（既定は案件単位、detail でコミット1件ずつ）。
 */
export function sampleSummaries(noteLevel: NoteLevel = 'project'): DaySummary[] {
	const events: ActivityEvent[] = SPECS.flatMap((s) =>
		s.at.map(([h, m]) => ({
			ts: jst(s.day, h, m),
			kind: s.kind,
			label: s.label,
			group: s.group
		}))
	);

	return summarize(events, {
		tz: DEFAULT_TZ,
		month: SAMPLE_MONTH,
		breakMinutes: DEFAULT_BREAK_MINUTES,
		perMsgMinutes: DEFAULT_PER_MSG_MINUTES,
		noteLevel
	});
}
