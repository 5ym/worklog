import {
	summarize,
	type ActivityEvent,
	type DaySummary,
	type NoteLevel
} from '#lib/worklog/summarize.js';
import { monthBounds, type DateRange } from '#lib/worklog/dates.js';
import type { SourceEvent } from './sources/event';
import { toCsv, toNotesTsv, toPasteTsv } from '#lib/worklog/output.js';
import { timesheetXlsx } from '#lib/worklog/xlsx.js';
import {
	connectionSummary,
	SOURCES,
	fetchSlackTimestamps,
	fetchGithubTimestamps,
	fetchGitlabTimestamps,
	fetchBacklogTimestamps,
	fetchJiraTimestamps,
	fetchOpenProjectTimestamps,
	fetchRedmineTimestamps,
	fetchPlaneTimestamps,
	fetchGoogleTimestamps
} from './sources';
import type { SourceKind } from './credentials';
import { usableConnections, type Plan } from './entitlement';
import {
	sanitizeMinutes,
	sanitizeMinutesOfDay,
	sanitizeTimeZone,
	type EstimationParams
} from './settings';
import { getWorkRules } from './work-rules';
import { computeOvertime, type OvertimeReport } from '#lib/worklog/overtime.js';
import { recordReportRun } from './report-log';
import { notifyError, notifyEvent } from './notify';

export {
	DEFAULT_TZ,
	DEFAULT_BREAK_MINUTES,
	DEFAULT_PER_MSG_MINUTES
} from '#lib/worklog/entitlement.js';
import {
	DEFAULT_TZ,
	DEFAULT_BREAK_MINUTES,
	DEFAULT_PER_MSG_MINUTES
} from '#lib/worklog/entitlement.js';

export interface ReportParams {
	month: string;
	tz: string;
	breakMinutes: number;
	perMsgMinutes: number;
	/** 稼働日の始まり（0時からの分）。深夜の活動を前日に寄せる。 */
	dayStartMinutes: number;
	/** 作業の材料の粒度。既定は案件単位（コミット1件ずつは細かすぎる）。 */
	noteLevel: NoteLevel;
	/**
	 * 取得する期間。無ければ month の月初〜月末。
	 * 日報は1日分しか要らないのに月全体を取ると、日付を動かすたびに十数秒かかる。
	 *
	 * **month の中に収めること。** summarize は稼働日が month に属する行だけを残すので、
	 * 月をまたぐ range を渡すと外側の日が黙って落ちる。
	 */
	range?: DateRange;
	/** 1日に並べる作業の材料の上限。無ければ稼働表の既定（MAX_NOTES_PER_DAY）。 */
	maxNotes?: number;
	/**
	 * 集計に使う接続の ID。null なら（ソースの選択に従って）全部。
	 *
	 * 掛け持ちで常駐先ごとに Slack ワークスペースが分かれている人が、
	 * **常駐先ごとの稼働表**を出すために要る。これが無いと A 社に B 社の稼働が
	 * 混ざった稼働表しか作れず、機能不足ではなく「間違った成果物」になる。
	 *
	 * 名前を付けて保存する「事業所グループ」は作っていない。
	 * まず正しい成果物を出せるようにするのが先で、名前付けは需要が出てからでよい。
	 */
	connectionIds: string[] | null;

	/**
	 * 集計に使うソース。既定は全部で、外したいものだけ落とす。
	 *
	 * 「精度の悪いソースを一時的に外して比べる」ために要る。
	 * 保存設定ではなく URL に載せるのは、条件を変えた稼働表を並べて比べたいのが
	 * 主な用途だから（同じ URL を開けば同じ条件で作り直せる）。
	 */
	sources: SourceKind[];
	/**
	 * Plane を待つ時間（ms）。無ければ画面用の DEADLINE_MS（12秒）。
	 *
	 * 画面は途中までの稼働表を「取得中」と書いて早く返すが、CSV の API は機械が読み、
	 * kot-autofill はそのまま打刻として申請する。途中のものを返さないよう、API だけ長く待つ
	 * （docs/decisions/0018）。
	 */
	planeDeadlineMs?: number;
}

export interface SourceResult {
	kind: SourceKind;
	connected: boolean;
	/** 今回の生成で使う対象に選ばれているか。false なら接続済みでも集計に入れない。 */
	selected: boolean;
	/** プランの上限内にある連携があるか。false なら接続済みでも集計に入らない。 */
	entitled: boolean;
	/** 接続数（複数ワークスペースなど）。0 なら未接続。 */
	connectionCount: number;
	/** そのうち今回の集計に使った数。connectionCount より少なければ一部を外している。 */
	usedConnections: number;
	count: number;
	/** 取得中にエラーが出た場合のみ入る。他ソースの集計は続行される。 */
	error: string | null;
	/** 取得にかかった時間(ms)。遅いソースを画面から特定できるようにする。 */
	ms: number;
	/**
	 * 時間切れで途中までしか入っていないとき、見終えた数と全体（今は Plane の作業項目だけ）。
	 * 取得は裏で続いているので、開き直すと埋まる。全部入っていれば null。
	 */
	pending: { done: number; total: number } | null;
}

/** ソースの取得の結果。途中までのものは pending を付ける。 */
interface Fetched {
	events: SourceEvent[];
	pending: { done: number; total: number } | null;
}

export interface Report {
	params: ReportParams;
	summaries: DaySummary[];
	sources: SourceResult[];
	eventCount: number;
	truncated: boolean;
	/** 労基法の区分ごとの内訳。設定で有効にした人だけ画面に出す。 */
	overtime: OvertimeReport;
	totals: { days: number; workMin: number; breakMin: number; breakCount: number };
}

/**
 * URL のクエリパラメータを解釈する。既定値はユーザーの保存設定（無ければ全体の既定）。
 * 不正な値は既定へ落とす — 特に tz は Intl が RangeError を投げるので必ず検証する。
 */
export function parseReportParams(
	month: string,
	url: URL,
	defaults: EstimationParams
): ReportParams {
	const q = url.searchParams;

	// チェックを外した項目はフォームから送られてこないので、「全部外した」と
	// 「そもそも指定していない」を hidden の srcset で区別する。
	// これが無いと全部外した瞬間に「指定なし = 全選択」へ戻ってしまう。
	const allKinds = SOURCES.map((s) => s.kind);
	const picked = q.getAll('src').filter((v): v is SourceKind => allKinds.includes(v as SourceKind));

	return {
		month,
		sources: q.has('srcset') ? picked : allKinds,
		// 接続単位の選択。ソースの選択とは別の軸で、両方が指定されていれば両方効く。
		// 画面は接続単位で送るが、srcset だけの URL も従来どおり動く。
		connectionIds: q.has('connset') ? q.getAll('conn') : null,
		tz: q.has('tz') ? sanitizeTimeZone(q.get('tz'), defaults.tz) : defaults.tz,
		breakMinutes: q.has('break')
			? sanitizeMinutes(q.get('break'), defaults.breakMinutes)
			: defaults.breakMinutes,
		perMsgMinutes: q.has('perMsg')
			? sanitizeMinutes(q.get('perMsg'), defaults.perMsgMinutes)
			: defaults.perMsgMinutes,
		dayStartMinutes: q.has('dayStart')
			? sanitizeMinutesOfDay(q.get('dayStart'), defaults.dayStartMinutes)
			: defaults.dayStartMinutes,
		noteLevel: q.get('notes') === 'detail' ? 'detail' : 'project'
	};
}

/**
 * 同じユーザーの生成が並走しないようにするロック。
 *
 * 生成は同期処理で十数秒かかるので、リロードを連打すると同じ処理が積み上がる。
 * 消費するのは本人のトークン枠なので他人に影響はしないが、待ち時間が伸びるだけ損なので、
 * 進行中の生成があればその Promise を共有する。
 *
 * プロセス内 Map で足りるのは、同一ユーザーのリクエストが同じ Pod に来る限りという前提。
 * 複数 Pod に分かれた場合は片方ずつ走るだけで、壊れはしない（保存しない処理なので）。
 */
const inFlight = new Map<string, Promise<Report>>();

/**
 * 稼働表を生成する。結果は保存しない。
 *
 * 保存しないのは意図的で、これは「推定値の下書き」であって記録ではないという製品ポジションを
 * 実装で担保するため。労務の正式記録として扱わせない線を守る。
 *
 * 1ソースが落ちても残りで集計を続ける。1つのサービスの障害で稼働表そのものが
 * 作れなくなるのは割に合わない（落ちたことは画面にはっきり出す）。
 */
export function generateReport(userId: string, params: ReportParams, plan: Plan): Promise<Report> {
	// パラメータが同じなら結果も同じなので、進行中のものに相乗りさせる
	const key = [
		userId,
		params.month,
		params.tz,
		params.breakMinutes,
		params.perMsgMinutes,
		params.dayStartMinutes,
		params.noteLevel,
		params.range ? `${params.range.start}..${params.range.end}` : 'month',
		params.maxNotes ?? 'default',
		// 待つ時間が違えば結果（途中かどうか）も違う。画面の生成に API が相乗りすると12秒で返ってしまう
		params.planeDeadlineMs ?? 'default',
		[...params.sources].sort().join('+'),
		params.connectionIds ? [...params.connectionIds].sort().join('+') : 'all',
		plan
	].join(':');
	const running = inFlight.get(key);
	if (running) return running;

	const started = runReport(userId, params, plan).finally(() => inFlight.delete(key));
	inFlight.set(key, started);
	return started;
}

async function runReport(userId: string, params: ReportParams, plan: Plan): Promise<Report> {
	const connections = connectionSummary(userId);
	let truncated = false;

	const selected = new Set(params.sources);
	// プランの上限を超えた連携は集計から外す（消しはしない。Pro にすればそのまま戻る）
	const planUsable = usableConnections(userId, plan);
	const chosen = params.connectionIds ? new Set(params.connectionIds) : null;
	const usable = chosen
		? new Set([...planUsable].filter((id) => chosen.has(id)))
		: planUsable;
	const usableCount = (kind: SourceKind) => connections[kind].filter((c) => usable.has(c.id)).length;
	const ok = (kind: SourceKind) => selected.has(kind) && usableCount(kind) > 0;

	const startedAt = Date.now();
	const range = params.range ?? monthBounds(params.month);

	// ソース間は並列。どれか1つが遅くても他を待たせない。
	// （ソース内の複数接続は直列。同じ接続先のレート制限を踏まないため）
	const results = await Promise.all([
		runSource('slack', ok('slack'), async () => {
			const r = await fetchSlackTimestamps(userId, range, usable);
			truncated = r.truncated;
			return r.events;
		}),
		runSource('github', ok('github'), () => fetchGithubTimestamps(userId, range, usable)),
		runSource('gitlab', ok('gitlab'), () => fetchGitlabTimestamps(userId, range, usable)),
		runSource('backlog', ok('backlog'), () =>
			fetchBacklogTimestamps(userId, range, usable)
		),
		runSource('jira', ok('jira'), () => fetchJiraTimestamps(userId, range, usable)),
		runSource('openproject', ok('openproject'), () =>
			fetchOpenProjectTimestamps(userId, range, usable)
		),
		runSource('redmine', ok('redmine'), () => fetchRedmineTimestamps(userId, range, usable)),
		// Plane は毎分60回の枠で待たされるので、決まった時間で取れた分だけを使う（docs/decisions/0017）
		runSource('plane', ok('plane'), () =>
			fetchPlaneTimestamps(userId, range, usable, params.planeDeadlineMs)
		),
		runSource('google', ok('google'), () => fetchGoogleTimestamps(userId, range, usable))
	]);

	// **どのソースに時間がかかったかを残す。**
	// 「生成が遅い」と言われても、これが無いと当てずっぽうで探すことになる。
	// 実際に「OpenProject が100秒超え」を追ったとき、再現しない状態から原因を
	// 詰められなかった。次に起きたときは証拠が残るようにする。
	const elapsed = Date.now() - startedAt;
	const breakdown = results
		.filter((r) => r.ms > 0)
		.sort((a, b) => b.ms - a.ms)
		.map(
			(r) =>
				`${r.kind}=${(r.ms / 1000).toFixed(1)}s` +
				(r.pending ? `(途中 ${r.pending.done}/${r.pending.total})` : '')
		)
		.join(' ');
	console.log(`[report] ${range.start}..${range.end} ${(elapsed / 1000).toFixed(1)}s ${breakdown}`);

	// Cloudflare は100秒で切る。そこに届く前に気づきたい。
	// API で Plane を長く待たせた分は、待つと決めた時間の中なので数えない（毎朝の初回で鳴り続ける）
	const slowMs = params.planeDeadlineMs
		? Math.max(0, ...results.filter((r) => r.kind !== 'plane').map((r) => r.ms))
		: elapsed;
	// 待つと決めた時間の中でも、Cloudflare の100秒に近づいたら知らせる
	if (slowMs >= SLOW_REPORT_MS || elapsed >= NEAR_LIMIT_MS) {
		notifyEvent(
			'稼働表の生成が遅い',
			[
				{ title: '対象月', value: params.month },
				{ title: '全体', value: `${(elapsed / 1000).toFixed(1)} 秒` }
			],
			{
				body: breakdown || '(内訳なし)',
				emoji: ':hourglass:',
				color: '#ca8a04',
				throttleKey: `${params.month}|${breakdown}`
			}
		);
	}

	// どのソース由来かでバッファの重みが変わるので、種別を保ったまま渡す
	const events: ActivityEvent[] = results
		.flatMap((r) => r.events.map((e) => ({ ...e, kind: r.kind })))
		.sort((a, b) => a.ts - b.ts);
	const summaries = summarize(events, params);

	// 生成したという事実だけを残す（稼働表の中身は保存しない）。
	// 早期利用期間の終了条件と、流入から「1枚出せた」までの到達率を測る唯一の材料。
	recordReportRun({
		userId,
		month: params.month,
		sources: results.filter((r) => r.events.length > 0).map((r) => r.kind),
		connections: usable.size,
		eventCount: events.length
	});

	return {
		params,
		summaries,
		sources: results.map(({ kind, events: srcEvents, error, ms, pending }) => ({
			kind,
			ms,
			pending,
			connected: connections[kind].length > 0,
			selected: selected.has(kind),
			connectionCount: connections[kind].length,
			usedConnections: usableCount(kind),
			entitled: usableCount(kind) > 0 || connections[kind].length === 0,
			count: srcEvents.length,
			error
		})),
		eventCount: events.length,
		truncated,
		overtime: computeOvertime(summaries, getWorkRules(userId)),
		totals: {
			days: summaries.length,
			workMin: summaries.reduce((a, s) => a + s.workMin, 0),
			breakMin: summaries.reduce((a, s) => a + s.breakMin, 0),
			breakCount: summaries.reduce((a, s) => a + s.breaks.length, 0)
		}
	};
}

/**
 * これを超えたら通知する。Cloudflare が100秒で切るので、その手前に置く。
 */
const SLOW_REPORT_MS = 45_000;

/** API で Plane を長く待たせたときでも、これを超えたら通知する。Cloudflare の100秒の手前 */
const NEAR_LIMIT_MS = 90_000;

async function runSource(
	kind: SourceKind,
	shouldRun: boolean,
	fn: () => Promise<SourceEvent[] | Fetched>
): Promise<{ kind: SourceKind; error: string | null; ms: number } & Fetched> {
	if (!shouldRun) return { kind, events: [], error: null, ms: 0, pending: null };
	const t0 = Date.now();
	try {
		const r = await fn();
		const { events, pending } = Array.isArray(r) ? { events: r, pending: null } : r;
		return { kind, events, pending, error: null, ms: Date.now() - t0 };
	} catch (e) {
		// 画面には出しているが、放置すると「特定のソースだけ全員落ちている」に気づけない
		notifyError('ソースの取得に失敗', e, kind);
		return {
			kind,
			events: [],
			error: e instanceof Error ? e.message : String(e),
			ms: Date.now() - t0,
			pending: null
		};
	}
}

export function reportToCsv(report: Report): string {
	return toCsv(report.summaries, report.overtime.rules.enabled ? report.overtime : undefined);
}

export function reportToTsv(report: Report): string {
	return toPasteTsv(report.summaries, report.params.month);
}

/** 「業務内容」の欄だけを貼るための1列 TSV。時刻の列とは別の場所にあるので分けて出す。 */
export function reportToNotesTsv(report: Report): string {
	return toNotesTsv(report.summaries, report.params.month);
}

/**
 * 提出できる形の稼働表 (.xlsx)。指定のテンプレートが無い人向け。
 *
 * ページのデータに載せて渡すので base64 にする（1か月分で数KB）。
 * 専用のダウンロード URL にすると、そのリクエストでもう一度ソース取得から
 * 生成し直すことになり、十数秒待たせてしまう。
 */
export function reportToXlsxBase64(report: Report): string {
	return Buffer.from(timesheetXlsx(report.summaries, report.params.month)).toString('base64');
}
