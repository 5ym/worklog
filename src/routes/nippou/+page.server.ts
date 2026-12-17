import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { configStatus } from '#lib/server/env.js';
import { sampleSummaries } from '#lib/worklog/sample.js';
import { formatNippou, weekdayLabel } from '#lib/worklog/nippou.js';
import { addDays, makeFormatter, workDate } from '#lib/worklog/dates.js';
import { generateReport, parseReportParams } from '#lib/server/report.js';
import { connectionSummary, hasAnyConnection } from '#lib/server/sources/index.js';
import { checkMonthAccess, getPlan, type Plan } from '#lib/server/entitlement.js';
import { getEffectiveDefaults } from '#lib/server/settings.js';
import { rememberIntent } from '#lib/server/intent.js';
import { notifyError } from '#lib/server/notify.js';
import { SOURCES } from '#lib/sources.js';
import { injectedFailure } from '#lib/server/e2e.js';

/**
 * 日報。
 *
 * ログイン前は「日報」で探して来た人の着地ページ。検索広告の実測で、稼働表という語彙は
 * 月140検索しかなく、需要は日報側（月8,100）にあった。同じ人（常駐・SES のエンジニア）が
 * 両方書いているので、製品は同じまま入口の言葉だけ変える。
 *
 * ログイン後は**その日1日分**の下書き。稼働表は月の表だが、日報を探して来た人が
 * 欲しいのは今日の分だけで、月の表から探させるとそこで戻る。
 * 集計は稼働表と同じ経路（generateReport）で、その日の行を取り出して日報の形にする。
 */

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const load: PageServerLoad = ({ locals, url, cookies, request }) => {
	if (!locals.user) {
		// ログイン後もこの言葉の画面へ戻すために、入口を覚えておく
		rememberIntent(cookies, 'nippou', url.protocol === 'https:');

		return { mode: 'landing' as const, config: configStatus(), sampleNippou: sampleNippou() };
	}

	return loadDay(locals.user.id, url, request.headers.has('x-worklog-sync'));
};

/**
 * 見本の日報。**本番と同じ formatNippou を通す。**
 * 手で書いた見本を置くと、実物と違うものを見せることになる。
 */
function sampleNippou(): string {
	// コミットメッセージや課題の件名が1件ずつ入るほうが実物に近いので detail を使う
	const days = sampleSummaries('detail');
	const day = days.reduce((best, d) => (d.notes.length > best.notes.length ? d : best));
	return formatNippou(day);
}

async function loadDay(userId: string, url: URL, sync: boolean) {
	const connections = connectionSummary(userId);
	// 見本を消してから接続を頼まない。登録した直後にこの画面へ来る人が多く、
	// LP で見た成果物が消えて作業依頼だけが残ると、何のために繋ぐのかが画面から失われる。
	if (!hasAnyConnection(connections))
		return { mode: 'connect' as const, sampleNippou: sampleNippou() };

	const defaults = getEffectiveDefaults(userId);
	// 「今日」は稼働日で数える。深夜1時は前日の続きなので、その日報は前日のもの
	const today = workDate(Date.now() / 1000, makeFormatter(defaults.tz), defaults.dayStartMinutes);

	const requested = url.searchParams.get('date') ?? today;
	if (!DATE_RE.test(requested) || Number.isNaN(Date.parse(`${requested}T00:00:00Z`))) {
		error(400, '日付は YYYY-MM-DD 形式で指定してください。');
	}
	if (requested > today) error(400, 'まだ来ていない日の日報は作れません。');
	const date = requested;
	const month = date.slice(0, 7);

	const plan = getPlan(userId);
	const access = checkMonthAccess(plan, month);
	if (!access.allowed) {
		return { mode: 'locked' as const, date, month, plan, freeFloor: access.floor, today };
	}

	const params = parseReportParams(month, url, defaults);
	// 日報は1件ずつのほうが実物に近い。稼働表と逆の既定なので、指定が無いときだけ変える
	if (!url.searchParams.has('notes')) params.noteLevel = 'detail';
	// その日の分だけ取る。月全体を取ると日付を動かすたびに十数秒かかる。
	// 稼働日は 5:00 始まりで翌日の未明にはみ出すが、各ソースが前後に余白を取っている
	params.range = { start: date, end: date };
	// 稼働表は表が読めなくなるので材料を切るが、日報は全部並んでいるほうが書きやすい
	params.maxNotes = Infinity;

	const body = buildBody(userId, params, plan, injectedFailure(url));

	return {
		mode: 'day' as const,
		date,
		weekday: weekdayLabel(date),
		today,
		prev: addDays(date, -1),
		next: date < today ? addDays(date, 1) : null,
		noteLevel: params.noteLevel,
		// 集計だけ後から流し込む（ネストした Promise はストリーミングされる）。
		// 集計を待ってからページを出すと、ボタンを押しても数秒なにも起きない。
		// x-worklog-sync なら待ってから返す（稼働表と同じ。curl・E2E 用）
		body: sync ? await body : body
	};
}

/**
 * 集計の結果。失敗も値で返す — ストリーミングした Promise が reject すると
 * クライアント側で扱いにくく、ページ全体がエラーになる。
 */
async function buildBody(
	userId: string,
	params: ReturnType<typeof parseReportParams>,
	plan: Plan,
	fault: Error | null
) {
	try {
		if (fault) throw fault;
		const report = await generateReport(userId, params, plan);
		const day = report.summaries.find((s) => s.date === params.range?.start) ?? null;
		return {
			text: day ? formatNippou(day) : null,
			sourceErrors: report.sources.filter((s) => s.error).map((s) => ({ kind: s.kind, error: s.error })),
			// 時間切れで途中までのソース（Plane）。黙って少ない日報を出すと、貼ってから欠けに気づけない
			pending: report.sources
				.filter((s) => s.pending && !s.error)
				.map((s) => ({
					label: SOURCES.find((x) => x.kind === s.kind)?.label ?? s.kind,
					done: s.pending!.done,
					total: s.pending!.total
				})),
			failed: null as string | null
		};
	} catch (e) {
		// ソース単位の失敗は runSource が拾って sourceErrors に載せるので、ここまで来るのは想定外。
		// ストリーミングの Promise は handleServerError を通らないので、通知は自分で出す。
		// 画面に返すのは定型文だけ（メッセージにトークン等が混ざりうる）
		console.error('[nippou]', e);
		notifyError('日報の集計に失敗', e, `/nippou ${params.range?.start ?? params.month}`);
		return {
			text: null,
			sourceErrors: [],
			pending: [] as { label: string; done: number; total: number }[],
			failed: '集計中にエラーが発生しました。時間をおいて開き直してください。'
		};
	}
}
