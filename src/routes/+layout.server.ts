import type { LayoutServerLoad } from './$types';
import { PLAN_LIMITED } from '#lib/server/entitlement.js';
import { isAdmin } from '#lib/server/admin.js';
import { isGoogleLoginConfigured } from '#lib/server/google-login.js';

export const load: LayoutServerLoad = ({ locals }) => {
	return {
		user: locals.user,
		// プラン制限を適用しているか。適用していない制限を画面が告知しないよう、全ページに配る
		limited: PLAN_LIMITED,
		isAdmin: isAdmin(locals.user),
		// ログイン手段は環境変数で決まる。用意できていないものを画面に出さない
		googleLoginReady: isGoogleLoginConfigured()
	};
};
