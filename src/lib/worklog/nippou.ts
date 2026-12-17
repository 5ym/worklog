import type { DaySummary } from './summarize';
import { fmtHM } from './dates';
import { notesPlain } from './output';

/**
 * 1日分の日報の下書き。
 *
 * 稼働表の1行（開始・終了・休憩・実働と、その日の作業の材料）を、日報の形に並べ直したもの。
 * 新しいデータは何も取らない。稼働表を出す常駐・SES の人はたいてい日報も書かされていて、
 * 稼働表が月1回の痛みなら日報は毎日の痛み。材料は同じなので出力の形を1つ足す。
 *
 * ## 埋めるのは「やったこと」だけ
 *
 * 「明日やること」「所感」は見出しだけ置いて空にする。活動ログから作れるのは
 * 何をしたかまでで、その先を生成すると本人が書いていない日報になる。
 * 空欄が残るのは、ここは人が書くところだと示すため。
 *
 * ## 件数は出さない
 *
 * 業務内容の TSV（notesPlain）と同じ理由。読むのは提出先の人で、投稿数やコミット数は
 * 説明ではなく雑音になる。
 */

const DOW = ['日', '月', '火', '水', '木', '金', '土'];

/** YYYY-MM-DD の曜日。時差の影響を受けないよう UTC の暦日として読む。 */
export function weekdayLabel(date: string): string {
	return DOW[new Date(`${date}T00:00:00Z`).getUTCDay()];
}

export function formatNippou(s: DaySummary): string {
	const lines = [
		`${s.date}（${weekdayLabel(s.date)}）`,
		'',
		'■ 稼働',
		`${s.start}〜${s.end}（休憩 ${fmtHM(s.breakMin)}、実働 ${fmtHM(s.workMin)}）`,
		'',
		'■ やったこと',
		notesPlain(s) || '・',
		'',
		'■ 明日やること',
		'・',
		'',
		'■ 所感',
		'・'
	];
	return lines.join('\n') + '\n';
}
