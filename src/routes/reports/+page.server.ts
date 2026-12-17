import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { isValidMonth, previousMonth } from '#lib/worklog/dates.js';
import { DEFAULT_TZ } from '#lib/server/report.js';

/** トップのフォームは GET /reports?month=YYYY-MM で来るので、正規の URL へ寄せる。 */
export const load: PageServerLoad = ({ url }) => {
	const month = url.searchParams.get('month') ?? '';
	const target = isValidMonth(month) ? month : previousMonth(new Date(), DEFAULT_TZ);

	const params = new URLSearchParams(url.searchParams);
	params.delete('month');
	const query = params.toString();

	redirect(303, `/reports/${target}${query ? `?${query}` : ''}`);
};
