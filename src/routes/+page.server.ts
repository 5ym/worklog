import type { PageServerLoad } from './$types';
import { connectionSummary, SOURCES } from '#lib/server/sources/index.js';
import { configStatus } from '#lib/server/env.js';
import { currentMonth, previousMonth } from '#lib/worklog/dates.js';
import { DEFAULT_TZ } from '#lib/server/report.js';
import { canAddConnection, freeMonthFloor, getPlan } from '#lib/server/entitlement.js';
import { sampleSummaries } from '#lib/worklog/sample.js';

export const load: PageServerLoad = ({ locals, url }) => {
	const plan = locals.user ? getPlan(locals.user.id) : null;
	return {
		config: configStatus(),
		sources: SOURCES,
		// 繋ぐ前に成果物を見せる。ログイン後は本物が出るので送らない
		sample: locals.user ? null : sampleSummaries().slice(0, 3),
		connections: locals.user ? connectionSummary(locals.user.id) : null,
		plan,
		// 連携をもう1つ増やせるか（種別ではなく数で決まる）
		canAdd: locals.user && plan ? canAddConnection(locals.user.id, plan) : false,
		freeFloor: freeMonthFloor(),
		currentMonth: currentMonth(new Date(), DEFAULT_TZ),
		// 「先月の稼働表を今から作れる」が売り物なので、既定値は先月にする
		defaultMonth: previousMonth(new Date(), DEFAULT_TZ),
		deleted: url.searchParams.has('deleted')
	};
};
