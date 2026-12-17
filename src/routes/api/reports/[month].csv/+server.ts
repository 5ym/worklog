import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { isValidMonth } from '#lib/worklog/dates.js';
import { resolveApiKey } from '#lib/server/api-keys.js';
import { dev } from '$app/env';
import * as env from '$app/env/private';
import { generateReport, parseReportParams, reportToCsv, type Report } from '#lib/server/report.js';
import { SOURCES } from '#lib/sources.js';
import type { SourceKind } from '#lib/worklog/entitlement.js';
import { connectionSummary, hasAnyConnection } from '#lib/server/sources/index.js';
import { checkMonthAccess, getPlan, recordPaywallHit } from '#lib/server/entitlement.js';
import { getEffectiveDefaults } from '#lib/server/settings.js';
import { notifyError } from '#lib/server/notify.js';

/**
 * 稼働表の CSV を API キーで取る。`GET /api/reports/2026-09.csv`
 *
 * 画面の「CSV をダウンロード」と**同じもの**を返す。同じ月・同じ設定なら同じ数字になるよう、
 * パラメータの解釈（保存した既定値・クエリでの上書き）とプランの判定は画面と同じ関数を通す。
 * cron や GitHub Actions が毎日取りに来る用途（[0015](../../../../../docs/decisions/0015-report-api.md)）。
 *
 * 認証は `Authorization: Bearer wl_…` だけ。**Cookie は見ない。** 画面の権限（連携の変更・
 * アカウントの削除）を機械に持たせないため、キーでできることは取得に限る。
 *
 * 失敗は JSON の `{ error }`。中身は定型文で、例外のメッセージ（トークン等が混ざりうる）は返さない。
 *
 * **欠けた CSV は返さない。** 取得が待ちきれなかったら 503 と `Retry-After`、ソースの取得に
 * 失敗したら 502。画面は途中でも出すが、ここは機械が読んで打刻に使う（docs/decisions/0018）。
 */

/**
 * Plane を待つ時間。運営時は前段の Cloudflare が100秒、経路（HTTPRoute）が110秒で切っていたので、
 * 他のソース（Google の20秒の打ち切りなど）と応答の分を残して75秒。画面の12秒より長く待ち、
 * それでも終わらなければ 503 にする（docs/decisions/0018）。
 */
const WAIT_MS = 75_000;
/** 待つ時間。`REPORT_API_WAIT_MS` は E2E が「待ちきれない」を短く起こす用で、本番ビルドでは読まない */
const waitMs = () => {
	if (!dev) return WAIT_MS;
	const v = Number(env.REPORT_API_WAIT_MS);
	return Number.isFinite(v) && v > 0 ? Math.min(v, WAIT_MS) : WAIT_MS;
};

/**
 * 503 のときに勧める待ち時間。裏の取得は続いていて、Plane の枠（毎分60回）で
 * 1分あたり60回ずつ進むので、1分おけば次は大きく進むか終わっている。
 */
const RETRY_AFTER_S = 60;

const LABELS = Object.fromEntries(SOURCES.map((s) => [s.kind, s.label])) as Record<SourceKind, string>;

const deny = (status: number, error: string, headers: Record<string, string> = {}) =>
	json({ error }, { status, headers: { 'Cache-Control': 'private, no-store', ...headers } });

export const GET: RequestHandler = async ({ params, url, request }) => {
	const userId = resolveApiKey(request.headers.get('authorization'));
	if (!userId) {
		return deny(401, 'API キーが必要です。アカウント画面で発行し、Authorization: Bearer で送ってください。', {
			'WWW-Authenticate': 'Bearer realm="worklog"'
		});
	}

	const month = params.month;
	if (!isValidMonth(month)) return deny(400, '月は YYYY-MM 形式で指定してください。');
	if (!hasAnyConnection(connectionSummary(userId))) {
		return deny(409, 'サービスが1つも接続されていません。連携画面で接続してください。');
	}

	const plan = getPlan(userId);
	const access = checkMonthAccess(plan, month);
	if (access.future) return deny(400, 'まだ来ていない月の稼働表は作れません。');
	// 画面と同じく、壁に当たった事実は残す（どれだけ遡りたいかの需要データ）
	if (access.wouldBeLocked) recordPaywallHit(userId, month);
	if (!access.allowed) {
		return deny(402, `${month} は Pro の対象です。無料プランで作れるのは ${access.floor} 以降です。`);
	}

	const reportParams = {
		...parseReportParams(month, url, getEffectiveDefaults(userId)),
		planeDeadlineMs: waitMs()
	};
	let report: Report;
	try {
		report = await generateReport(userId, reportParams, plan);
	} catch (e) {
		// ソース単位の失敗は runSource が拾うので、ここまで来るのは想定外。画面側と同じ扱い
		console.error('[api/reports]', e);
		notifyError('稼働表の集計に失敗 (API)', e, `/api/reports/${month}.csv`);
		return deny(500, '集計中にエラーが発生しました。時間をおいて再試行してください。');
	}

	// **欠けた稼働表は 200 で返さない。** 読む側（kot-autofill）は出勤・退勤・休憩をそのまま打刻として
	// 申請するので、欠けた分だけ勤怠が間違う。画面は「取得中」「失敗」と書けるが、CSV には書く場所が無い
	const pending = report.sources.filter((s) => s.pending && !s.error);
	if (pending.length > 0) {
		const progress = pending
			.map((s) => `${LABELS[s.kind]} ${s.pending!.done}/${s.pending!.total}`)
			.join('、');
		console.log(`[api/reports] ${month} 途中なので 503 (${progress})`);
		return deny(
			503,
			`取得が終わっていません（${progress}）。裏で取得を続けているので、${RETRY_AFTER_S} 秒ほどおいて取り直してください。`,
			{ 'Retry-After': String(RETRY_AFTER_S) }
		);
	}
	const failed = report.sources.filter((s) => s.error);
	if (failed.length > 0) {
		// 中身（s.error）は返さない。トークン等が混ざりうる。理由は画面で見られる
		const names = failed.map((s) => LABELS[s.kind]).join('、');
		return deny(502, `${names} の取得に失敗しました。稼働表の画面で理由を確かめてください。`);
	}

	return new Response(reportToCsv(report), {
		headers: {
			'Content-Type': 'text/csv; charset=utf-8',
			'Content-Disposition': `attachment; filename="worklog-${month}.csv"`,
			// 稼働表は保存しない（プライバシーポリシー）。途中の CDN にも残させない
			'Cache-Control': 'private, no-store'
		}
	});
};
