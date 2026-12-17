import { addMonths, currentMonth } from './dates';

/**
 * プランの判定ルール（運営時の料金プラン）。
 *
 * Free: 連携は1つまで / 対象は今月+先月 / 生成は無制限 / CSV・TSV 出力あり
 * Pro : 連携は無制限 / 全期間の遡及
 *
 * 「Free は Slack のみ」から「Free は1連携まで」に変えた（2026-07-31）。
 * 理由は2つ。Slack を使っていない現場の人が Free で何もできず即離脱すること、
 * そして Pro の動機が遡及だけだと一度片付けたら解約されること。
 * 連携数なら掛け持ち・複数ソースの人に毎月効き続ける。
 *
 * 生成回数や出力形式では絞らない。回数制限は「パラメータを変えて再計算する」という
 * 本質的な使い方を壊し、出力制限は「請求のために提出する」というジョブ自体を止めるため。
 *
 * ここは純粋関数だけを置く(DB も環境変数も見ない)。
 * ルールをテストできる状態に保つのが目的で、環境の読み取りは server 側で行う。
 */

export type Plan = 'free' | 'pro';

export type SourceKind =
	| 'slack'
	| 'github'
	| 'gitlab'
	| 'backlog'
	| 'jira'
	| 'openproject'
	| 'redmine'
	| 'plane'
	| 'google';

/** Free で遡れる月数(当月を含む)。今月+先月 = 2 */
export const FREE_MONTH_WINDOW = 2;

/**
 * Free で持てる連携の数。ソースの種別は問わない。
 *
 * 1にしているのは「1つ繋げば稼働表は作れる」という製品の主張と揃えるため。
 * 精度を上げたい人・掛け持ちの人だけが Pro に来る形にする。
 */
export const FREE_CONNECTION_LIMIT = 1;

export const DEFAULT_TZ = 'Asia/Tokyo';
/**
 * 休憩とみなす無活動の長さ（分）。
 *
 * 60 から 45 に下げた。労基法34条は6時間超で45分以上の休憩を義務づけているので、
 * 法定どおり45分ちょうどの昼休みを取る人が多い。閾値が60分だとそれを検出できず、
 * 休憩を実働に混ぜてしまい「実働7時間・休憩0分」という、提出したら
 * 明らかにおかしい行が出る。
 *
 * （法律そのものが根拠なのではなく、法定最低の45分に休憩を合わせる運用が
 *   多いことが根拠。閾値を下げすぎると長い会議や集中作業まで休憩と誤判定する）
 */
export const DEFAULT_BREAK_MINUTES = 45;
export const DEFAULT_PER_MSG_MINUTES = 15;

/** Free で遡れる一番古い月。 */
export function freeMonthFloor(now: Date, tz: string, window = FREE_MONTH_WINDOW): string {
	return addMonths(currentMonth(now, tz), -(window - 1));
}

export interface MonthAccess {
	allowed: boolean;
	/** 未来の月は Pro でも生成できない(データが無いので) */
	future: boolean;
	floor: string;
	/**
	 * 制限を適用していれば Free ではロックされていた月か。
	 * enforce=false（早期利用期間）でも立つ。「壁を立てていたら何人が当たったか」を
	 * 測るために使う — 正式リリース時の境界を数字で決めるための唯一のデータ。
	 */
	wouldBeLocked: boolean;
}

export function checkMonthAccess(args: {
	plan: Plan;
	month: string;
	now: Date;
	tz: string;
	/** false ならプラン制限を適用しない(早期利用期間に全員へ開けるため) */
	enforce: boolean;
}): MonthAccess {
	const { plan, month, now, tz, enforce } = args;
	const floor = freeMonthFloor(now, tz);

	if (month > currentMonth(now, tz)) {
		return { allowed: false, future: true, floor, wouldBeLocked: false };
	}

	const wouldBeLocked = plan === 'free' && month < floor;
	return {
		allowed: !wouldBeLocked || !enforce,
		future: false,
		floor,
		wouldBeLocked
	};
}

/** 持てる連携の数。Pro と早期利用期間は無制限。 */
export function connectionLimit(plan: Plan, enforce: boolean): number {
	return plan === 'pro' || !enforce ? Infinity : FREE_CONNECTION_LIMIT;
}

export interface ConnectionRef {
	id: string;
	createdAt: number;
}

/**
 * 集計に使ってよい連携を選ぶ。上限を超えている分は落とす。
 *
 * 早期利用期間に3つ繋いだ人が、制限の開始で全部使えなくなるのは筋が悪い。
 * **古いものから残す**ことで、最初に繋いだ本命が生き続ける。
 * 連携そのものは消さない（Pro にすればそのまま全部戻る）。
 */
export function usableConnectionIds(
	plan: Plan,
	enforce: boolean,
	connections: ConnectionRef[]
): Set<string> {
	const limit = connectionLimit(plan, enforce);
	if (limit === Infinity) return new Set(connections.map((c) => c.id));

	return new Set(
		[...connections]
			.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
			.slice(0, limit)
			.map((c) => c.id)
	);
}
