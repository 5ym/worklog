import type { PageServerLoad } from './$types';
import { getBillingState } from '#lib/server/billing.js';
import { configStatus } from '#lib/server/env.js';
import { freeMonthFloor } from '#lib/server/entitlement.js';

export const load: PageServerLoad = ({ locals, url }) => {
	return {
		billing: locals.user ? getBillingState(locals.user.id) : null,
		stripeReady: configStatus().stripe,
		freeFloor: freeMonthFloor(),
		canceled: url.searchParams.has('canceled'),
		next: url.searchParams.get('next')
	};
};
