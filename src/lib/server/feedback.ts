import { db, nowSec } from './db';
import { randomId } from './crypto';
import { notifyEvent } from './notify';
import { maskEmail } from '#lib/worklog/redact.js';

/**
 * 連携ソースの要望を受け取る。
 *
 * 置き場所は連携画面で、理由は「使いたいサービスが無い」と気づく瞬間がそこだから。
 * 外部のフィードバックサービスを使わないのは、CSP を緩めずに済むことと、
 * 「データをどこにも送らない」という訴求と噛み合わないため。
 *
 * paywall_hits と同じ思想で、記録するだけ。集計も判断も人がやる。
 */

export const MAX_BODY_LENGTH = 500;

export function recordSourceRequest(
	userId: string,
	body: string,
	connectedKinds: string[]
): { ok: true } | { ok: false; error: string } {
	const text = body.trim();
	if (!text) return { ok: false, error: '内容を入力してください。' };
	if (text.length > MAX_BODY_LENGTH) {
		return { ok: false, error: `${MAX_BODY_LENGTH}文字以内で入力してください。` };
	}

	db()
		.prepare(
			'INSERT INTO source_requests (id, user_id, body, connected, created_at) VALUES (?, ?, ?, ?, ?)'
		)
		.run(randomId(), userId, text, connectedKinds.join(','), nowSec());

	// 通知する。管理画面を見に行かないと気づけないと、**要望が来ていること自体を知るのが遅れる。**
	// 「繋ぎたいサービスが無い」は離脱の直前に書かれるので、鮮度がそのまま価値になる。
	const email = (
		db().prepare('SELECT email FROM identities WHERE user_id = ? LIMIT 1').get(userId) as
			| { email: string | null }
			| undefined
	)?.email;
	notifyEvent(
		'連携の要望',
		[
			{ title: '接続済み', value: connectedKinds.join(', ') || '（まだ無い）' },
			{ title: '送信者', value: maskEmail(email) }
		],
		{ body: text, emoji: ':bulb:', color: '#ca8a04' }
	);

	return { ok: true };
}
