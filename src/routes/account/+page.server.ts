import { redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getBillingState, refreshSubscription } from '#lib/server/billing.js';
import { notifyError } from '#lib/server/notify.js';
import { connectionSummary } from '#lib/server/sources/index.js';
import { configStatus } from '#lib/server/env.js';
import { freeMonthFloor } from '#lib/server/entitlement.js';
import { getApiKeyInfo, issueApiKey, revokeApiKey } from '#lib/server/api-keys.js';

export const load: PageServerLoad = async ({ locals, url }) => {
	if (!locals.user) redirect(303, '/');

	// 請求ポータルからの復帰。webhook より先に戻ってくるので、ここで引き直す。
	if (url.searchParams.has('refresh')) {
		try {
			await refreshSubscription(locals.user.id);
		} catch (e) {
			// 失敗しても webhook 側で反映されるので画面は止めない
			notifyError('請求ポータル復帰時の同期に失敗', e);
		}
	}

	return {
		billing: getBillingState(locals.user.id),
		connections: connectionSummary(locals.user.id),
		stripeReady: configStatus().stripe,
		freeFloor: freeMonthFloor(),
		upgraded: url.searchParams.has('upgraded'),
		confirmError: url.searchParams.has('confirm_error'),
		apiKey: getApiKeyInfo(locals.user.id),
		// curl の例に載せる。前段が Host をそのまま渡すので、プロキシ配下でも公開 URL になる
		apiOrigin: url.origin
	};
};

/**
 * API キーの発行と無効化。
 *
 * ここだけフォームアクションなのは、**発行したキーを一度だけ画面に出す**ため。
 * +server.ts で 303 にするとキーを URL に載せて渡すことになり、履歴やログに残る。
 * アクションなら再描画されるページの `form` にだけ入り、リロードすれば消える。
 */
export const actions: Actions = {
	apiKeyCreate: ({ locals }) => {
		if (!locals.user) redirect(303, '/');
		return { apiKey: issueApiKey(locals.user.id) };
	},
	apiKeyRevoke: ({ locals }) => {
		if (!locals.user) redirect(303, '/');
		revokeApiKey(locals.user.id);
		return { apiKeyRevoked: true };
	}
};
