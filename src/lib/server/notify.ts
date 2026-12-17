import * as env from '$app/env/private';
import { maskEmail, redact, shorten } from '#lib/worklog/redact.js';

/**
 * エラーを Mattermost の incoming webhook へ流す。
 *
 * 設計上の制約が3つある。
 *
 * 1. **応答を止めない。** 通知は待たずに投げっぱなしにする。Mattermost が落ちていても
 *    アプリの応答は返す。通知の失敗はログに出すだけで、再送もしない。
 * 2. **秘密を送らない。** エラーメッセージや URL には資格情報が混ざりうる
 *    （Backlog は `?apiKey=` をクエリに載せる）。送る前に必ず伏せる。
 * 3. **溢れさせない。** 同じ原因のエラーは連続して起きる。同一の内容は一定時間に1回だけ送り、
 *    抑制した分は次に送るときに件数として添える。毎分同じ通知が来る状態は、
 *    結局「見ない」に行き着く。
 */

const WEBHOOK = () => env.MATTERMOST_WEBHOOK_URL?.trim();

export const isNotifyConfigured = () => Boolean(WEBHOOK());

/** 同じ内容を再送するまでの間隔。 */
const THROTTLE_SEC = 10 * 60;

interface Seen {
	at: number;
	/** 抑制した件数 */
	skipped: number;
}
const seen = new Map<string, Seen>();


/**
 * 同じ内容を送りすぎないための判定。
 *
 * エラーだけでなく、利用者の操作に由来する通知（連携の失敗など）にも要る。
 * 鍵を間違えた人が5回やり直すと、こちらには5通届く。
 */
function throttle(key: string): { send: boolean; suppressed: number } {
	const now = Math.floor(Date.now() / 1000);
	const prev = seen.get(key);
	if (prev && now - prev.at < THROTTLE_SEC) {
		prev.skipped++;
		return { send: false, suppressed: 0 };
	}
	const suppressed = prev?.skipped ?? 0;
	seen.set(key, { at: now, skipped: 0 });
	return { send: true, suppressed };
}

const suppressedField = (n: number) =>
	n > 0 ? [{ title: '抑制した件数', value: `直前の${THROTTLE_SEC / 60}分で ${n} 件` }] : [];

function describe(error: unknown): string {
	if (error instanceof Error) {
		return redact(shorten(`${error.name}: ${error.message}\n${error.stack ?? ''}`));
	}
	return redact(shorten(String(error)));
}

/**
 * エラーを通知する。**await しないこと**（呼び出し側の応答を遅らせない）。
 *
 * @param title  何が起きたか。抑制のキーにもなるので、可変値を混ぜない
 * @param detail 追加情報（パスやソース名など）
 */
function post(payload: unknown, url: string): void {
	void fetch(url, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(payload)
	}).catch((e) => {
		// 通知の失敗で本体を巻き込まない。再送もしない。
		console.error('[notify] Mattermost への送信に失敗しました', e);
	});
}

/**
 * エラー以外の出来事を通知する（新規登録など）。**await しないこと**。
 *
 * 抑制しない。エラーと違って連続で起きるものではないし、
 * まとめられて件数だけ届いても意味が無い（誰が来たかを知りたい）。
 */
export function notifyEvent(
	title: string,
	fields: { title: string; value: string }[],
	options: { body?: string; emoji?: string; color?: string; throttleKey?: string } = {}
): void {
	const url = WEBHOOK();
	if (!url) return;

	let extra: { title: string; value: string }[] = [];
	if (options.throttleKey) {
		const { send, suppressed } = throttle(`${title}|${options.throttleKey}`);
		if (!send) return;
		extra = suppressedField(suppressed);
	}

	post(
		{
			text: `${options.emoji ?? ':tada:'} worklog: ${title}`,
			attachments: [
				{
					color: options.color ?? '#16a34a',
					// 利用者が書いた文章は本文に置く。フィールドは2列に並ぶので、長い文が入ると読めない
					...(options.body ? { text: '```\n' + redact(shorten(options.body)) + '\n```' } : {}),
					fields: [...fields, ...extra].map((f) => ({ ...f, value: redact(f.value), short: true }))
				}
			]
		},
		url
	);
}

/**
 * 到達率のダイジェスト。**抑制しない**（呼び出し側が「動きが無い日は送らない」を担保する）。
 */
export function notifyDigest(day: string, body: string, action: string): void {
	const url = WEBHOOK();
	if (!url) return;

	post(
		{
			text: `:bar_chart: worklog: 到達率 (${day})`,
			attachments: [{ color: '#2563eb', text: '```\n' + body + '\n```\n' + action }]
		},
		url
	);
}

export function notifyError(title: string, error: unknown, detail?: string): void {
	const url = WEBHOOK();
	if (!url) return;

	const body = describe(error);
	const { send, suppressed } = throttle(`${title}|${body.slice(0, 200)}`);
	if (!send) return;

	const fields = [];
	if (detail) fields.push({ title: '対象', value: redact(detail) });
	fields.push(...suppressedField(suppressed));

	post(
		{
			text: `:rotating_light: worklog: ${title}`,
			attachments: [{ color: '#dc2626', text: '```\n' + body + '\n```', fields }]
		},
		url
	);
}

/**
 * 連携に失敗したことを知らせる。
 *
 * これまで画面にエラーを出すだけで、ログにも通知にも残していなかった。**到達率で
 * 一番見たいのが「登録 → 連携で落ちる」なのに、落ちた理由が誰にも見えていなかった。**
 * 実際に「繋げない」と言われて、何を入れたのかも何が起きたのかも分からなかった。
 *
 * 同じ人が同じ失敗を繰り返すので抑制する（鍵を間違えた人は5回やり直す）。
 */
export function notifyConnectFailure(kind: string, email: string | null, message: string): void {
	notifyEvent(
		'連携に失敗',
		[
			{ title: 'ソース', value: kind },
			{ title: '本人', value: maskEmail(email) }
		],
		{
			body: message,
			emoji: ':electric_plug:',
			color: '#ea580c',
			throttleKey: `${kind}|${email ?? ''}|${message.slice(0, 120)}`
		}
	);
}
