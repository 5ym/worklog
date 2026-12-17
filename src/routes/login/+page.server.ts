import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = ({ locals }) => {
	// 既に入っているなら見せる意味が無い
	if (locals.user) redirect(303, '/');
	return {};
};
