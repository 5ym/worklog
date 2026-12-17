import { dev } from '$app/env';
import * as env from '$app/env/private';

/**
 * E2E テスト専用の故障注入。集計が想定外の例外を投げたときの画面を、外から起こすため。
 *
 * ログインの E2E 経路（routes/auth/e2e）と同じく二重に閉じている:
 *   1. `dev` が false（= 本番ビルド）なら何もしない
 *   2. `E2E_LOGIN_SECRET` が未設定、または `e2e_fail` の値と一致しなければ何もしない
 *
 * 本番の環境変数に E2E_LOGIN_SECRET が混入しても 1 があるので開かない。
 */
export function injectedFailure(url: URL): Error | null {
	const secret = env.E2E_LOGIN_SECRET;
	if (!dev || !secret) return null;
	if (url.searchParams.get('e2e_fail') !== secret) return null;
	return new Error('E2E: injected failure');
}
