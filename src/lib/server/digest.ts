import { db, nowSec } from './db';
import { funnel } from './admin';
import { DIGEST_HOUR, DIGEST_TZ } from './env';
import { notifyDigest, notifyEvent } from './notify';
import { makeFormatter } from '#lib/worklog/dates.js';
import {
	EXIT_GENERATED,
	diagnose,
	dueDay,
	formatActivity,
	formatDigest,
	reachedExit,
	sameSnapshot,
	type FunnelSnapshot
} from '#lib/worklog/digest.js';
import { recentActivity } from './funnel-events';

/**
 * 到達率を毎朝1通だけ流す。
 *
 * 管理画面を見に行くのを覚えていられない、というのが動機。ただし
 * **何も動いていない日は送らない。** 毎日同じ数字が届く状態にすると、
 * 動いた日の通知まで読み飛ばすようになる。
 *
 * 専用のスケジューラは持たず、リクエストのついでに判定する（セッションの掃除と同じ形）。
 * readiness の疎通が定期的に来るので、無風でも判定自体は回る。
 */

const fmt = makeFormatter(DIGEST_TZ);

const DAY_KEY = 'digest_last_day';
const SNAPSHOT_KEY = 'digest_last_snapshot';

function getState(key: string): string | null {
	const row = db().prepare('SELECT value FROM app_state WHERE key = ?').get(key) as
		| { value: string }
		| undefined;
	return row?.value ?? null;
}

function setState(key: string, value: string): void {
	db()
		.prepare(
			`INSERT INTO app_state (key, value, updated_at) VALUES (?, ?, ?)
			 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
		)
		.run(key, value, nowSec());
}

function readSnapshot(): FunnelSnapshot | null {
	const raw = getState(SNAPSHOT_KEY);
	if (!raw) return null;
	try {
		return JSON.parse(raw) as FunnelSnapshot;
	} catch {
		// 形が壊れていたら「前回は無かった」として扱う。差分が出せないだけで通知は出る。
		return null;
	}
}

export function maybeSendDigest(now: number = nowSec()): void {
	const day = dueDay(now, fmt, DIGEST_HOUR);
	if (!day) return;
	if (getState(DAY_KEY) === day) return;

	// 送る前に日付を記録する。通知が失敗しても、その日のうちに何度も試さない。
	setState(DAY_KEY, day);

	const current = funnel();
	const previous = readSnapshot();
	const activity = recentActivity(now - 24 * 3600);

	// 動きが無い日は黙る。前回のスナップショットも更新しない
	// （次に動いたとき、最後に送った時点からの差が出るようにするため）。
	// 到達率の数字が同じでも、連携画面を見ただけの人がいた日は送る —
	// 「登録したのに連携しなかった」はまさに知りたい動きだから。
	if (sameSnapshot(current, previous) && activity.length === 0) return;

	setState(SNAPSHOT_KEY, JSON.stringify(current));
	notifyDigest(day, formatDigest(current, previous) + formatActivity(activity), diagnose(current));

	if (reachedExit(current, previous)) {
		notifyEvent('早期利用期間の終了条件に到達', [
			{ title: '稼働表を生成した人', value: `${current.generated} 人（条件は ${EXIT_GENERATED} 人）` },
			{ title: '次にやること', value: '2週間前に画面で告知して、月の半ばに制限を有効にする' }
		]);
	}
}
