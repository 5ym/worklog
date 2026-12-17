import { fail, redirect } from '@sveltejs/kit';
import type { Action, Actions, PageServerLoad } from './$types';
import {
	connectSlack,
	connectBacklog,
	connectJira,
	connectGitlab,
	connectOpenProject,
	connectRedmine,
	connectPlane,
	connectionSummary,
	SOURCES
} from '#lib/server/sources/index.js';
import { deleteCredentialById, type SourceKind } from '#lib/server/credentials.js';
import { slackAppCreateUrl } from '#lib/slack-manifest.js';
import { isGithubAppConfigured } from '#lib/server/github-app.js';
import { isJiraOAuthConfigured } from '#lib/server/jira-oauth.js';
import { isGoogleOAuthConfigured } from '#lib/server/google-oauth.js';
import { isSlackOAuthConfigured } from '#lib/server/slack-oauth.js';
import { notifyConnectFailure } from '#lib/server/notify.js';
import {
	canAddConnection,
	connectionCount,
	connectionLimitFor,
	getPlan,
	usableConnections
} from '#lib/server/entitlement.js';
import { MAX_BODY_LENGTH, recordSourceRequest } from '#lib/server/feedback.js';
import { recordFunnelEvent } from '#lib/server/funnel-events.js';

const KINDS = SOURCES.map((s) => s.kind);

export const load: PageServerLoad = ({ locals }) => {
	if (!locals.user) redirect(303, '/');
	// connect_view はここでは記録しない。先読み（hover）でも load が走るため。
	// 実際に描画されたことを /connect/seen が受ける。
	const plan = getPlan(locals.user.id);
	return {
		plan,
		// 上限に達していれば、どのソースも「追加できない」状態になる（種別では絞らない）
		canAdd: canAddConnection(locals.user.id, plan),
		connectionCount: connectionCount(locals.user.id),
		connectionLimit: connectionLimitFor(plan),
		// 上限を超えている分は集計に入らないので、画面でも区別して見せる
		usableIds: [...usableConnections(locals.user.id, plan)],
		connections: connectionSummary(locals.user.id),
		slackAppCreateUrl: slackAppCreateUrl(),
		githubAppReady: isGithubAppConfigured(),
		jiraOAuthReady: isJiraOAuthConfigured(),
		googleOAuthReady: isGoogleOAuthConfigured(),
		slackOAuthReady: isSlackOAuthConfigured(),
		maxRequestLength: MAX_BODY_LENGTH
	};
};

const str = (form: FormData, key: string) => String(form.get(key) ?? '');

/**
 * ソースごとに違うのはフォームの読み取りだけなので、そこだけを表に持つ。
 * GitHub は App のインストール（/connect/github/install）で繋ぐのでフォームを持たない。
 */
const CONNECTORS: Partial<
	Record<SourceKind, (userId: string, form: FormData) => Promise<unknown>>
> = {
	slack: (userId, f) => connectSlack(userId, str(f, 'token')),
	gitlab: (userId, f) => connectGitlab(userId, { url: str(f, 'url'), token: str(f, 'token') }),
	backlog: (userId, f) =>
		connectBacklog(userId, { space: str(f, 'space'), apiKey: str(f, 'apiKey') }),
	jira: (userId, f) =>
		connectJira(userId, {
			url: str(f, 'url'),
			email: str(f, 'email'),
			apiToken: str(f, 'apiToken'),
			projects: str(f, 'projects')
		}),
	redmine: (userId, f) =>
		connectRedmine(userId, {
			url: str(f, 'url'),
			apiKey: str(f, 'apiKey'),
			projects: str(f, 'projects')
		}),
	openproject: (userId, f) =>
		connectOpenProject(userId, {
			url: str(f, 'url'),
			apiKey: str(f, 'apiKey'),
			projects: str(f, 'projects')
		}),
	plane: (userId, f) =>
		connectPlane(userId, {
			url: str(f, 'url'),
			workspace: str(f, 'workspace'),
			apiKey: str(f, 'apiKey'),
			projects: str(f, 'projects')
		})
};

/**
 * 接続アクション。どのソースのフォームでエラーが出たかを画面で出し分けるため kind を返す。
 * プラン外のソースはサーバー側でも弾く（UI を隠すだけでは防御にならない）。
 */
const connect = (kind: SourceKind): Action =>
	async ({ request, locals }) => {
		if (!locals.user) redirect(303, '/');
		const userId = locals.user.id;
		recordFunnelEvent(userId, 'connect_attempt', kind);

		if (!canAddConnection(userId, getPlan(userId))) {
			// 上限で弾かれたのも「試したのに繋げなかった」。到達率の上では失敗と同じ
			recordFunnelEvent(userId, 'connect_error', kind);
			return fail(403, {
				kind,
				error: 'Free で繋げる連携は1つまでです。増やすには管理者に Pro を付けてもらってください。'
			});
		}

		const connector = CONNECTORS[kind];
		if (!connector) return fail(400, { kind, error: 'このソースはフォームからは接続できません。' });

		try {
			await connector(userId, await request.formData());
			recordFunnelEvent(userId, 'connect_success', kind);
			return { ok: true, kind };
		} catch (e) {
			const message = e instanceof Error ? e.message : String(e);
			// メッセージは記録しない（URL 等を含みうる）。どのソースで詰まったかだけ持つ
			recordFunnelEvent(userId, 'connect_error', kind);
			// 画面に出すだけだと、繋げなかった人がいることに誰も気づけない
			notifyConnectFailure(kind, locals.user.email, message);
			// 入力されたトークンは絶対に返さない(フォームの再表示にも載せない)
			return fail(400, { kind, error: message });
		}
	};

export const actions: Actions = {
	slack: connect('slack'),
	gitlab: connect('gitlab'),
	backlog: connect('backlog'),
	jira: connect('jira'),
	openproject: connect('openproject'),
	redmine: connect('redmine'),
	plane: connect('plane'),

	/** 「繋ぎたいサービスが無い」の受け口。何を繋いでいたかも一緒に残す。 */
	sourceRequest: async ({ request, locals }) => {
		if (!locals.user) redirect(303, '/');

		const body = str(await request.formData(), 'body');
		const summary = connectionSummary(locals.user.id);
		const connected = KINDS.filter((k) => summary[k].length > 0);
		const result = recordSourceRequest(locals.user.id, body, connected);

		if (!result.ok) return fail(400, { requestError: result.error });
		return { requested: true };
	},

	/** 接続は1ソースに複数ありうるので、種別ではなく接続 ID で消す。 */
	disconnect: async ({ request, locals }) => {
		if (!locals.user) redirect(303, '/');

		const form = await request.formData();
		const kind = str(form, 'kind') as SourceKind;
		if (!KINDS.includes(kind)) return fail(400, { error: '不正なソース指定です。' });

		// 他人の接続 ID を投げられても消えないよう、ユーザー ID を条件に入れて消す
		if (!deleteCredentialById(locals.user.id, str(form, 'id'))) {
			return fail(400, { kind, error: 'その接続は見つかりませんでした。' });
		}
		return { ok: true, kind, disconnected: true };
	}
};
