import type { LayoutServerLoad } from './$types';
import { EARLY_ACCESS } from '#lib/server/entitlement.js';
import { isAdmin } from '#lib/server/admin.js';
import { isGoogleLoginConfigured } from '#lib/server/google-login.js';

export const load: LayoutServerLoad = ({ locals }) => {
	return {
		user: locals.user,
		// 早期利用期間は制限を適用しない。適用していない制限を画面が告知しないよう、
		// 全ページで文言を切り替えるために配る。
		earlyAccess: EARLY_ACCESS,
		isAdmin: isAdmin(locals.user),
		// ログイン手段は環境変数で決まる。用意できていないものを画面に出さない
		googleLoginReady: isGoogleLoginConfigured()
	};
};
