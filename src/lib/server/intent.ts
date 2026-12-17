import type { Cookies } from '@sveltejs/kit';

/**
 * 入口の意図。
 *
 * 「日報」で探して来た人は /nippou に着地するが、ログインすると稼働表の画面に流れていた。
 * 探していたものと違う画面に出るとそこで戻る。どの入口から来たかを覚えておいて、
 * ログイン後もその言葉の画面へ戻す。
 *
 * 値は入口の名前だけ。個人を識別するものは入れない。
 */
export const INTENT_COOKIE = 'worklog_intent';

export type Intent = 'nippou' | 'kadouhyou';

const INTENT_MAX_AGE = 60 * 60 * 24 * 30;

export function rememberIntent(cookies: Cookies, intent: Intent, secure: boolean) {
	cookies.set(INTENT_COOKIE, intent, {
		path: '/',
		httpOnly: true,
		sameSite: 'lax',
		secure,
		maxAge: INTENT_MAX_AGE
	});
}

/** ログイン直後に出す画面。稼働表の人と意図の無い人はトップ（稼働表の月画面）。 */
export function postLoginPath(cookies: Cookies): string {
	return cookies.get(INTENT_COOKIE) === 'nippou' ? '/nippou' : '/';
}
