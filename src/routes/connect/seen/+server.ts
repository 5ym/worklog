import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { recordFunnelEvent } from '#lib/server/funnel-events.js';

/**
 * 連携画面を「実際に見た」ことの記録。
 *
 * 以前は `/connect` の load で記録していたが、`app.html` の
 * `data-sveltekit-preload-data="hover"` により、ヘッダーの連携リンクに
 * **マウスを乗せただけで load が走り**、connect_view が入っていた。
 * 先読みと本当の遷移はサーバー側では区別できない（どちらも __data.json を取りに来て、
 * 先読み済みなら遷移時に再取得しない）ので、画面が描画されたことをブラウザから伝える。
 *
 * JS が無効なら記録されない。数え落とす側に倒すのは意図的で、
 * 「見ていないのに見たことになる」より「見たのに数え落とす」ほうが判断を誤らせない。
 */
export const POST: RequestHandler = ({ locals }) => {
	if (!locals.user) error(401);
	recordFunnelEvent(locals.user.id, 'connect_view');
	return new Response(null, { status: 204 });
};
