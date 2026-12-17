import { error, redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { isValidMonth } from '#lib/worklog/dates.js';
import {
	generateReport,
	parseReportParams,
	reportToCsv,
	reportToNotesTsv,
	reportToTsv,
	reportToXlsxBase64,
	type ReportParams
} from '#lib/server/report.js';
import { notifyError } from '#lib/server/notify.js';
import { injectedFailure } from '#lib/server/e2e.js';
import { connectionSummary, hasAnyConnection, SOURCES } from '#lib/server/sources/index.js';
import { checkMonthAccess, getPlan, recordPaywallHit, type Plan } from '#lib/server/entitlement.js';
import {
	getEffectiveDefaults,
	getSavedSettings,
	toTimeInput,
	GLOBAL_DEFAULTS
} from '#lib/server/settings.js';
import { getWorkRules } from '#lib/server/work-rules.js';

export const load: PageServerLoad = async ({ params, url, locals, request }) => {
	if (!locals.user) redirect(303, '/');
	if (!isValidMonth(params.month)) error(400, '月は YYYY-MM 形式で指定してください。');

	const userId = locals.user.id;
	if (!hasAnyConnection(connectionSummary(userId))) redirect(303, '/connect');

	const plan = getPlan(userId);
	const access = checkMonthAccess(plan, params.month);
	const sourceLabels = Object.fromEntries(SOURCES.map((s) => [s.kind, s.label]));

	if (access.future) error(400, 'まだ来ていない月の稼働表は作れません。');

	// 「どの月を作ろうとしたか」は早期利用期間（制限なし）でも記録する。
	// 正式リリース時の境界を数字で決めるための唯一のデータなので、ここを落とさない。
	if (access.wouldBeLocked) recordPaywallHit(userId, params.month);

	if (!access.allowed) {
		return {
			locked: true as const,
			month: params.month,
			plan,
			freeFloor: access.floor,
			sourceLabels
		};
	}

	const reportParams = parseReportParams(params.month, url, getEffectiveDefaults(userId));

	// 集計は後から流し込む（ネストした Promise はストリーミングされる）。
	// 集計を待ってからページを出すと、活動の多い月は十数秒なにも起きない。
	// ジョブキューを持つのは超軽量スタートの範囲を超えるので、今はこれで進める。
	const result = buildResult(userId, reportParams, plan, injectedFailure(url));

	return {
		locked: false as const,
		month: params.month,
		params: reportParams,
		plan,
		sourceLabels,
		connections: connectionSummary(userId),
		dayStartTime: toTimeInput(reportParams.dayStartMinutes),
		saved: getSavedSettings(userId),
		globalDefaults: GLOBAL_DEFAULTS,
		workRules: getWorkRules(userId),
		defaultsFlag: url.searchParams.get('defaults'),
		rulesFlag: url.searchParams.get('rules'),
		// x-worklog-sync: 集計を待ってから返す。ブラウザ以外（curl・E2E）が表の入った
		// HTML を1回で受け取るための入口。ページ側は Promise でも値でも同じに描く
		result: request.headers.has('x-worklog-sync') ? await result : result
	};
};

/**
 * 集計と出力一式。失敗も値で返す — ストリーミングした Promise が reject すると
 * ページ全体がエラー画面に飛ぶ。表の場所にだけ出して、設定は触れるままにしておく。
 */
async function buildResult(
	userId: string,
	reportParams: ReportParams,
	plan: Plan,
	fault: Error | null
) {
	try {
		if (fault) throw fault;
		const report = await generateReport(userId, reportParams, plan);
		return {
			failed: null as string | null,
			report,
			csv: reportToCsv(report),
			tsv: reportToTsv(report),
			notesTsv: reportToNotesTsv(report),
			xlsxBase64: reportToXlsxBase64(report)
		};
	} catch (e) {
		// ソース単位の失敗は runSource が拾って report.sources に載せるので、ここまで来るのは想定外。
		// ストリーミングの Promise は handleServerError を通らないので、通知は自分で出す。
		// 画面に返すのは定型文だけ（メッセージにトークン等が混ざりうる）
		console.error('[report]', e);
		notifyError('稼働表の集計に失敗', e, `/reports/${reportParams.month}`);
		return {
			failed: '集計中にエラーが発生しました。時間をおいて開き直してください。',
			report: null,
			csv: '',
			tsv: '',
			notesTsv: '',
			xlsxBase64: ''
		};
	}
}
