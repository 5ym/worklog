import { localParts } from './dates';

/**
 * 到達率の定期通知。**数字を出すだけでなく、次に見る場所まで書く。**
 *
 * 管理画面を見に行くのを覚えていられないので通知する、というのが出発点だが、
 * 数字だけ届いても「で、どうするんだっけ」で止まる。落ちている場所から
 * 次に手を付ける対象が一意に決まるので、そこまで含めて1通にする。
 *
 * ここは純粋関数だけ置く（DB も env も触らない）。判定を実データ無しで検証したいため。
 */

export interface FunnelSnapshot {
	users: number;
	/** 1つ以上連携した人 */
	connected: number;
	/** 稼働表を1回以上生成した人 */
	generated: number;
	/** 生成した結果、活動が1件以上あった人 */
	withEvents: number;
	/** 生成の総回数 */
	runs: number;
}

/** 早期利用期間の終了条件（0006）。「稼働表を生成した人」がこの数に達したら告知に入る。 */
export const EXIT_GENERATED = 30;

/**
 * 送る日を決める。送信済みの日付と違えば送る、という使い方をする。
 *
 * 「指定時刻ちょうどに送る」ではなく「その時刻を過ぎた最初のアクセスで送る」形にしている。
 * 専用のスケジューラを持たず、リクエストのついでに動かしているため。
 * Pod が落ちていて時刻を跨いでも、次に起きたときに送られる。
 */
export function dueDay(nowSec: number, fmt: Intl.DateTimeFormat, hour = 9): string | null {
	const { date, time } = localParts(nowSec, fmt);
	return Number(time.slice(0, 2)) >= hour ? date : null;
}

/**
 * 落ちている場所から、次に見る／直す対象を1つに絞る。
 *
 * **重い順に判定する。** 複数当てはまるときに全部並べると、結局どれから手を付けるかを
 * また考えることになる。
 */
export function diagnose(f: FunnelSnapshot): string {
	if (f.users === 0) {
		return '流入がまだ無い。**製品ではなく出し先の問題**なので、作るものは変わらない。';
	}
	if (f.connected === 0) {
		return '登録はあるが誰も連携していない。**連携の手順が重い。** Slack の罠2つが効いている可能性が高い。';
	}
	if (f.generated > 0 && f.withEvents < f.generated) {
		const n = f.generated - f.withEvents;
		return `**最優先。** 連携して生成したのに活動が0件だった人が ${n} 人いる。宣伝を増やす前に、バッファの倍率と休憩の閾値を見直す。`;
	}
	if (f.generated < f.connected) {
		return '連携したのに生成まで届いていない人がいる。生成の導線か、待ち時間の見せ方を疑う。';
	}
	if (f.withEvents > 0) {
		return `1枚出せている人が ${f.withEvents} 人。ここから先は数字では分からないので、**本人に精度を聞く。**`;
	}
	return '連携まで来ている。生成されるのを待つ。';
}

const LABELS: [keyof FunnelSnapshot, string][] = [
	['users', '登録した'],
	['connected', '1つ以上連携した'],
	['generated', '稼働表を生成した'],
	['withEvents', '活動が1件以上あった']
];

/**
 * 前回との差を添えて整形する。
 *
 * 差が出ない日は呼び出し側で送らない。**動いていない日に届く通知は、
 * 動いた日の通知まで読まれなくする。**
 */
export function formatDigest(now: FunnelSnapshot, prev: FunnelSnapshot | null): string {
	const lines = LABELS.map(([key, label]) => {
		const n = now[key];
		const d = prev ? n - prev[key] : 0;
		return `${label.padEnd(9, '　')} ${String(n).padStart(3)}${d > 0 ? ` (+${d})` : ''}`;
	});
	lines.push(`生成の回数　　　 ${String(now.runs).padStart(3)}`);
	return lines.join('\n');
}

/** 到達率イベントの段別集計。人数はイベント単位の重複なし。 */
export interface ActivityItem {
	event: string;
	users: number;
	details: { detail: string; users: number }[];
}

const ACTIVITY_LABELS: [string, string][] = [
	['connect_view', '連携画面を見た　'],
	['connect_attempt', '連携を試した　　'],
	['connect_error', '連携に失敗した　'],
	['connect_success', '連携できた　　　']
];

/**
 * 「昨日の動き」の段。ダイジェストの本文に足す。
 *
 * 到達率の合計（formatDigest）は累計なので、「今日誰がどこまで進んだか」が読めない。
 * 広告で登録した人が連携画面すら見ていないのか、試して失敗したのかは、
 * ここの段差で分かる（見た > 試した なら導線、試した > できた なら手順の問題）。
 */
export function formatActivity(items: ActivityItem[]): string {
	if (items.length === 0) return '';

	const lines = ['', '昨日の動き:'];
	for (const [event, label] of ACTIVITY_LABELS) {
		const item = items.find((i) => i.event === event);
		if (!item) continue;
		const breakdown =
			item.details.length > 0
				? `（${item.details.map((d) => `${d.detail} ${d.users}`).join(' / ')}）`
				: '';
		lines.push(`${label} ${String(item.users).padStart(3)}人${breakdown}`);
	}
	// 既知のイベント以外は出さない（増やすときはラベルごと足す）
	return lines.length > 2 ? lines.join('\n') : '';
}

/** 早期利用期間の終了条件に届いたか。届いた回だけ通知する。 */
export function reachedExit(now: FunnelSnapshot, prev: FunnelSnapshot | null): boolean {
	return now.generated >= EXIT_GENERATED && (prev?.generated ?? 0) < EXIT_GENERATED;
}

export function sameSnapshot(a: FunnelSnapshot, b: FunnelSnapshot | null): boolean {
	if (!b) return false;
	return (
		a.users === b.users &&
		a.connected === b.connected &&
		a.generated === b.generated &&
		a.withEvents === b.withEvents &&
		a.runs === b.runs
	);
}
