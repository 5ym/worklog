import {
	makeFormatter,
	clockHMFrom,
	localDayStartEpoch,
	workDate,
	DEFAULT_DAY_START_MINUTES
} from './dates';
import type { SourceKind } from './entitlement';

// ---------- 日ごと集計 (セッション方式) ----------
// 出自: cli/lib/summarize.ts (CLI 廃止に伴いこちらを正とする)
//
// 稼働モデル (活動のない空白は稼働ではない、という前提):
//   - 各イベントに「その前後どれくらい働いていたか」のバッファを与える(ソース別・非対称)。
//   - バッファ込みで breakMinutes 以上空いたら区切る(=非稼働の休憩)。
//     → イベントが1件しかない日でも稼働が0にならない。
//   - 稼働開始 = 最初のセッション開始、稼働終了 = 最後のセッション終了、
//     休憩 = セッション間の空白、実働 = 終了 - 開始 - 休憩。

export interface SummarizeOptions {
	tz: string;
	month: string;
	breakMinutes: number;
	perMsgMinutes: number;
	/** 稼働日の始まり（0時からの分）。既定は 5:00。 */
	dayStartMinutes?: number;
	/** 作業の材料の粒度。既定は案件単位。 */
	noteLevel?: NoteLevel;
	/**
	 * 1日に並べる作業の材料の上限。既定は MAX_NOTES_PER_DAY。
	 * 稼働表は表が読めなくなるので切るが、日報は全部並んでいるほうが書きやすい。
	 */
	maxNotes?: number;
}

/** 活動イベント。どのソース由来かでバッファの重みが変わる。 */
export interface ActivityEvent {
	ts: number;
	kind: SourceKind;
	/** 細かいほうの見出し（コミットメッセージ・チケット件名）。 */
	label?: string;
	/** 粗いほうの見出し＝案件の単位（リポジトリ・プロジェクト・チャンネル）。 */
	group?: string;
}

/**
 * 作業の材料をどの粒度で出すか。
 *
 * project: 案件の単位でまとめる（既定）。稼働表に書くのは「どの案件をやったか」なので、
 *          コミット1件ずつ並べるより実際に書く内容に近い。
 * detail : コミットメッセージやチケット件名を1件ずつ。何をしたか思い出せないときに使う。
 */
export type NoteLevel = 'project' | 'detail';

/** 1日に並べる見出しの上限。多すぎると表が読めない。 */
export const MAX_NOTES_PER_DAY = 8;

/** 作業の材料。同じ案件・同じ見出しはまとめて件数で持つ。 */
export interface DayNote {
	name: string;
	count: number;
	/**
	 * どのソース由来か。
	 *
	 * リポジトリ名もチケットのプロジェクト名も、それ単体では**どこの記録か分からない**
	 * （`UZone` は GitHub のリポジトリなのか Backlog のプロジェクトなのか読めない）。
	 * 稼働表の作業内容を書くときにここが分からないと、結局アプリを開き直すことになる。
	 */
	kind: SourceKind;
}

/**
 * ソースごとのバッファの重み。perMsgMinutes（既定15分）の倍率。
 *
 * **非対称にしているのが要点。** コミットは作業の「区切り」に打つものなので、
 * セッションの先頭がコミットなら、その手前にはまとまった作業があったはず。
 * 逆にコミット直後も作業が続いているなら、それは同じセッションに入るので後ろは短くてよい。
 * チャットの投稿は作業の途中に出てくるので前後対称でよい。
 *
 * **少なめに倒している。** 請求に使う下書きなので、多めに出て後から削られるより、
 * 少なく出て本人が足すほうが安全。
 *
 * 数字は測定値ではなく事前分布。実データでの較正がフェーズ1の主目的
 * （docs/decisions/0007）。GitHub 単体の実働がバッファ相当しか出なかった実測から、
 * コミット1件を前後7.5分ずつとするのが小さすぎることは分かっている。
 *
 * ## 後ろは全ソース 0.25 に下げた（利用者からの較正）
 *
 * バッファが効くのは**セッションの先頭と末尾だけ**（途中のイベントは間隔がそのまま実働に入る）。
 * つまり後ろバッファは実質「その日・その塊の終わりをどれだけ伸ばすか」で、
 * **作業が続いていたなら次のイベントが出るはず**なので、出ていない以上そこは長く取らない。
 *
 * Slack は前も 0.25 にした。チャットの投稿は作業の途中に出るもので、
 * コミットと違って「その手前にまとまった作業がある」とは言えない。
 * 活動が密なぶんセッションの区切り数も多く、ここが一番効く
 * （投稿の多い日で1日あたり30分〜1時間ぶん実働が下がる）。
 */
export const SOURCE_BUFFER: Record<SourceKind, { before: number; after: number }> = {
	slack: { before: 0.25, after: 0.25 },
	github: { before: 3, after: 0.25 },
	// push はコミット相当だが、コメントや MR など軽いイベントも混ざる
	gitlab: { before: 2, after: 0.25 },
	// チケットを書くまでに多少の作業はあるが、コミットほどではない
	backlog: { before: 1, after: 0.25 },
	jira: { before: 1, after: 0.25 },
	openproject: { before: 1, after: 0.25 },
	redmine: { before: 1, after: 0.25 },
	plane: { before: 1, after: 0.25 },
	// 編集はまとめられて「期間」で返るため、区間そのものが既に稼働を表している。
	// 前を大きく取ると二重に伸びる
	google: { before: 1, after: 0.25 }
};

export interface BreakPeriod {
	from: string;
	to: string;
}

export interface DaySummary {
	date: string; // YYYY-MM-DD
	start: string; // H:MM (最初のセッション開始)
	end: string; // H:MM (最後のセッション終了)
	breaks: BreakPeriod[]; // セッション間の休憩(非稼働)
	breakMin: number;
	workMin: number; // 実働 = 終了 - 開始 - 休憩
	count: number; // 活動イベント数
	sessions: number;
	/** その日の作業の材料（多い順）。稼働時間には影響しない。 */
	notes: DayNote[];
	/** 上限で切り捨てた見出しの種類数。 */
	notesOmitted: number;
}

export function summarize(events: ActivityEvent[], opts: SummarizeOptions): DaySummary[] {
	const fmt = makeFormatter(opts.tz);
	const breakThresholdSec = opts.breakMinutes * 60;

	const dayStart = opts.dayStartMinutes ?? DEFAULT_DAY_START_MINUTES;

	const before = (e: ActivityEvent) => SOURCE_BUFFER[e.kind].before * opts.perMsgMinutes * 60;
	const after = (e: ActivityEvent) => SOURCE_BUFFER[e.kind].after * opts.perMsgMinutes * 60;

	// 稼働日ごとにイベントをまとめる。暦日ではないので、深夜の活動は前日に入る。
	const byDay = new Map<string, ActivityEvent[]>();
	for (const e of events) {
		const date = workDate(e.ts, fmt, dayStart);
		if (!date.startsWith(opts.month)) continue;
		(byDay.get(date) ?? byDay.set(date, []).get(date)!).push(e);
	}

	const summaries: DaySummary[] = [];
	for (const [date, list] of [...byDay.entries()].sort()) {
		list.sort((a, b) => a.ts - b.ts);

		// バッファ込みで閾値以上の空白があればセッションを分ける。
		// 生のタイムスタンプ差ではなくバッファ込みで見るのは、
		//   1. 「活動の痕跡がまったく無い時間」のほうが閾値の意味として素直
		//   2. バッファがギャップより長いと休憩の開始が終了を追い越して壊れる
		// の2点による。
		const sessions: { first: ActivityEvent; last: ActivityEvent }[] = [];
		let cur = { first: list[0], last: list[0] };
		for (let i = 1; i < list.length; i++) {
			const gap = list[i].ts - before(list[i]) - (cur.last.ts + after(cur.last));
			if (gap >= breakThresholdSec) {
				sessions.push(cur);
				cur = { first: list[i], last: list[i] };
			} else {
				cur.last = list[i];
			}
		}
		sessions.push(cur);

		// 稼働日の枠は [その日の dayStart, 24時間後 - 30秒]。バッファがはみ出しても枠内に収める。
		// 枠を超えて伸ばすと、翌日の稼働と時間が重なる。
		const head = sessions[0];
		const tail = sessions[sessions.length - 1];
		// localDayStartEpoch は「その暦日の中の時刻」を渡す必要がある。
		// 稼働日 date に属していても暦日は翌日でありうる（深夜の活動）ので、ずらしてから渡す。
		const dayBase = localDayStartEpoch(head.first.ts - dayStart * 60, date, fmt) + dayStart * 60;
		// 丸めで翌稼働日に繰り上がらないよう、枠の端はきっちり1分手前にする
		const dayEnd = dayBase + 24 * 3600 - 60;
		const startEpoch = Math.max(head.first.ts - before(head.first), dayBase);
		const endEpoch = Math.min(tail.last.ts + after(tail.last), dayEnd);

		// 分に丸めて整合性を取る(貼り付け値からスプシが再計算する 稼働=終了-開始-休憩 と一致させる)
		const startMinAbs = Math.round(startEpoch / 60);
		const endMinAbs = Math.round(endEpoch / 60);
		const spanMin = endMinAbs - startMinAbs;

		// 実働 = 各セッションの (span + 先頭の手前バッファ + 末尾の後ろバッファ)
		let workSec = 0;
		for (const s of sessions) {
			workSec += s.last.ts - s.first.ts + before(s.first) + after(s.last);
		}
		const workMin = Math.min(spanMin, Math.round(workSec / 60));
		const breakMin = spanMin - workMin;

		// 休憩の時間帯(セッション末尾+後ろバッファ 〜 次セッション先頭-手前バッファ)
		const breaks: BreakPeriod[] = [];
		for (let i = 1; i < sessions.length; i++) {
			breaks.push({
				from: clockHMFrom(sessions[i - 1].last.ts + after(sessions[i - 1].last), dayBase, dayStart),
				to: clockHMFrom(sessions[i].first.ts - before(sessions[i].first), dayBase, dayStart)
			});
		}

		summaries.push({
			date,
			start: clockHMFrom(startEpoch, dayBase, dayStart),
			end: clockHMFrom(endEpoch, dayBase, dayStart),
			breaks,
			breakMin,
			workMin,
			count: list.length,
			...collectNotes(list, opts.noteLevel ?? 'project', opts.maxNotes ?? MAX_NOTES_PER_DAY),
			sessions: sessions.length
		});
	}
	return summaries;
}

/**
 * その日の作業の材料を集める。
 *
 * 同じ案件（同じ見出し）は1行にまとめて件数で持つ。同じチャンネルに何十回投稿した日に
 * 「#general」が何十行も並んでも意味がない。多い順に並べるのは、その日の主な作業が
 * 先頭に来るようにするため。
 */
function collectNotes(
	events: ActivityEvent[],
	level: NoteLevel,
	max: number
): { notes: DayNote[]; notesOmitted: number } {
	// ソースをまたいで同じ名前が出ることがある（Slack の #worklog と GitHub の worklog など）。
	// 別のものなので混ぜない。キーはソースと名前の組。
	const counts = new Map<string, DayNote>();
	for (const e of events) {
		// detail は細かいほうを優先、project は粗いほうを優先。どちらも無ければ数えない。
		const name = level === 'detail' ? (e.label ?? e.group) : (e.group ?? e.label);
		if (!name) continue;
		const key = `${e.kind}\u0000${name}`;
		const hit = counts.get(key);
		if (hit) hit.count++;
		else counts.set(key, { name, count: 1, kind: e.kind });
	}

	const all = [...counts.values()].sort(
		(a, b) => b.count - a.count || a.name.localeCompare(b.name)
	);

	return {
		notes: all.slice(0, max),
		notesOmitted: Math.max(0, all.length - max)
	};
}
