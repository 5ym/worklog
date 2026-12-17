import { error, fail } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import {
	deleteSourceRequest,
	isAdmin,
	isAllowlisted,
	setAdminFlag,
	overview,
	paywallByMonth,
	recentUsers,
	settingsDistribution,
	sourceRequests
} from '#lib/server/admin.js';
import { ADMIN_IDENTIFIERS, ENFORCE_PLAN_LIMITS } from '#lib/server/env.js';

export const load: PageServerLoad = ({ locals }) => {
	// 権限が無ければ存在自体を伏せる（403 だと URL の存在が分かってしまう）
	if (!isAdmin(locals.user)) error(404, 'Not found');

	return {
		// いま本番で制限が効いているかを見えるようにする。**ここから変えられるようにはしない。**
		// 課金の可否を決めるスイッチを web の管理画面に置くと、管理アカウントが取られた時点で
		// 触られる。git と cluster の2つの資格情報が要る今の形のほうが強い。
		// また DB のフラグにするとマニフェストと実態がずれ、リポジトリを読んでも真実が分からなくなる。
		enforcePlanLimits: ENFORCE_PLAN_LIMITS,
		overview: overview(),
		requests: sourceRequests(),
		paywall: paywallByMonth(),
		settings: settingsDistribution(),
		users: recentUsers(),
		// 許可リスト由来の管理者はフラグを外しても権限が残るので、画面で区別して見せる
		allowlistedIdentifiers: ADMIN_IDENTIFIERS,
		selfId: locals.user!.id
	};
};

export const actions: Actions = {
	/** 管理者の付け外し。呼び出し元が管理者であることを毎回確認する。 */
	role: async ({ request, locals }) => {
		if (!isAdmin(locals.user)) error(404, 'Not found');

		const form = await request.formData();
		const targetUserId = String(form.get('userId') ?? '');
		const grant = String(form.get('grant') ?? '') === '1';

		const result = setAdminFlag(locals.user!, targetUserId, grant);
		if (!result.ok) return fail(400, { roleError: result.error });

		return { roleChanged: true, granted: grant };
	},

	/** 対応が済んだ要望を消す。残っている＝未対応、という状態にするための操作。 */
	deleteRequest: async ({ request, locals }) => {
		if (!isAdmin(locals.user)) error(404, 'Not found');

		const id = String((await request.formData()).get('id') ?? '');
		if (!deleteSourceRequest(id)) return fail(400, { requestError: '見つかりませんでした。' });

		return { requestDeleted: true };
	}
};
