import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import {
	Client,
	startApp,
	startBacklogStub,
	startGithubStub,
	startJiraStub,
	startJiraOAuthStub,
	startMattermostStub,
	startGoogleStub,
	connectGoogleApp,
	JIRA_CLOUD_ID,
	githubAppEnv,
	installGithubApp,
	startGitlabStub,
	startRedmineStub,
	startOpenProjectStub,
	startPlaneStub,
	PLANE_KEY,
	PLANE_ME,
	PLANE_WORKSPACE,
	startSlackStub,
	tableRows,
	text,
	type App,
	connectSlackOAuth
} from './helpers';
import { previousMonth } from '../src/lib/worklog/dates';

/**
 * 補助3ソース（GitHub / Backlog / OpenProject）の取得ロジック。
 * ここは Slack と違ってスタブが無く、一度も実行されていなかった。
 *
 * 確認するのは「各ソースの活動が集計に入るか」と「1つ落ちても他で続くか」。
 */

const E2E_SECRET = 'e2e-secret';
const targetMonth = previousMonth(new Date(), 'Asia/Tokyo');
const [year, month] = targetMonth.split('-').map(Number);

/** 対象月の10日、JST の時刻から epoch 秒 */
const at = (h: number, m: number) => Date.UTC(year, month - 1, 10, h - 9, m) / 1000;
/** 同じ時刻の ISO 文字列（GitHub / Backlog / OpenProject は ISO で返す） */
const iso = (h: number, m: number) => new Date(at(h, m) * 1000).toISOString();

let app: App;
let slack: ReturnType<typeof startSlackStub>;
let github: ReturnType<typeof startGithubStub>;
let backlog: ReturnType<typeof startBacklogStub>;
let op: ReturnType<typeof startOpenProjectStub>;
let gitlab: ReturnType<typeof startGitlabStub>;
let redmine: ReturnType<typeof startRedmineStub>;
let c: Client;

beforeAll(async () => {
	slack = startSlackStub([at(9, 0)]);
	// 2件目は rebase した想定。author 10:30 / committer 18:00 の両方が活動として入る。
	github = startGithubStub([iso(10, 0), [iso(10, 30), iso(18, 0)]]);
	backlog = startBacklogStub([iso(13, 0)]);
	op = startOpenProjectStub([iso(15, 0)]);
	gitlab = startGitlabStub([iso(16, 0)]);
	redmine = startRedmineStub([iso(17, 0)]);

	app = await startApp({
		SLACK_API_BASE: slack.url,
		GITHUB_API_BASE: github.url,
		BACKLOG_API_BASE: backlog.url,
		E2E_LOGIN_SECRET: E2E_SECRET,
		...githubAppEnv(),
		ENFORCE_PLAN_LIMITS: 'false' // Slack 以外のソースを Free でも繋げるようにする
	});

	c = new Client(app.origin);
	await c.post('/auth/e2e', { secret: E2E_SECRET, email: 'sources@example.com' });
}, 120_000);

afterAll(() => {
	app?.close();
	slack?.close();
	github?.close();
	backlog?.close();
	op?.close();
	gitlab?.close();
	redmine?.close();
});

it('6ソースすべてを接続できる', async () => {
	await c.post('/connect?/slack', { token: 'xoxp-e2e' });
	await installGithubApp(c);
	await c.post('/connect?/backlog', { space: 'example', apiKey: 'bl_e2e' });
	// OpenProject は URL がユーザー入力なので http のスタブへ直接向けられる
	await c.post('/connect?/openproject', { url: op.url, apiKey: 'op_e2e', projects: '' });
	// GitLab と Redmine も URL がユーザー入力なので http のスタブへ直接向けられる
	await c.post('/connect?/gitlab', { url: gitlab.url, token: 'glpat-e2e' });
	await c.post('/connect?/redmine', { url: redmine.url, apiKey: 'rm_e2e', projects: '' });

	// 4件すべてが保存されていること（画面の文字列ではなく DB で確かめる）
	const db = new Database(app.dbPath, { readonly: true });
	const kinds = db
		.query('SELECT kind FROM source_credentials ORDER BY kind')
		.all()
		.map((r) => (r as { kind: string }).kind);
	db.close();
	expect(kinds).toEqual(['backlog', 'github', 'gitlab', 'openproject', 'redmine', 'slack']);

	const body = text((await c.get('/connect')).html);
	expect(body).toContain('e2e-org'); // GitHub App のインストール先
	expect(body).toContain('example.backlog.com'); // スペース名が正規化されている
	expect(body).toContain('E2E OP'); // OpenProject のユーザー名
	expect(body).toContain('e2e-gl'); // GitLab のユーザー名
	expect(body).toContain('例 太郎'); // Redmine のユーザー名
});

it('6ソースの活動がすべて集計に入る', async () => {
	const res = await c.get(`/reports/${targetMonth}`);
	const body = text(res.html);

	expect(res.status).toBe(200);
	expect(body).toContain('Slack: 1件');
	expect(body).toContain('GitHub: 3件'); // author 2件 + rebase の committer 1件
	expect(body).toContain('Backlog: 1件');
	expect(body).toContain('OpenProject: 1件');
	expect(body).toContain('GitLab: 1件');
	expect(body).toContain('Redmine: 1件');
	expect(body).toContain('活動イベント 8件');

	// 9:00〜18:00 の活動（最後は rebase した committer 日時）なので、その前後に広がる
	const row = tableRows(res.html)[0];
	expect(row[0]).toBe(`${targetMonth}-10`);
	expect(row[1]).toBe('8:56');
	expect(row[2]).toBe('18:04');
}, 60_000);

it('1ソースが落ちても他ソースで集計を続ける', async () => {
	// GitHub のコミット取得だけ 401 を返すスタブに差し替える
	github.close();
	const failing = startGithubStub([], true);
	const app2 = await startApp({
		SLACK_API_BASE: slack.url,
		GITHUB_API_BASE: failing.url,
		BACKLOG_API_BASE: backlog.url,
		E2E_LOGIN_SECRET: E2E_SECRET,
		...githubAppEnv(),
		ENFORCE_PLAN_LIMITS: 'false'
	});

	try {
		const c2 = new Client(app2.origin);
		await c2.post('/auth/e2e', { secret: E2E_SECRET, email: 'partial@example.com' });
		await c2.post('/connect?/slack', { token: 'xoxp-e2e' });
		await installGithubApp(c2);

		const body = text((await c2.get(`/reports/${targetMonth}`)).html);

		expect(body).toContain('GitHub'); // 失敗した旨が出る
		expect(body).toContain('取得失敗');
		expect(body).toContain('Slack: 1件'); // Slack の集計は続いている
		expect(body).toContain(`${targetMonth} の稼働表`); // 稼働表自体は出る
	} finally {
		app2.close();
		failing.close();
	}
}, 180_000);

it('Slack の検索結果が上限に達したら警告を出す', async () => {
	const many = startSlackStub([at(9, 0)], 999); // paging.pages > MAX_PAGES
	const app3 = await startApp({
		SLACK_API_BASE: many.url,
		E2E_LOGIN_SECRET: E2E_SECRET
	});

	try {
		const c3 = new Client(app3.origin);
		await c3.post('/auth/e2e', { secret: E2E_SECRET, email: 'trunc@example.com' });
		await c3.post('/connect?/slack', { token: 'xoxp-e2e' });

		const body = text((await c3.get(`/reports/${targetMonth}`)).html);
		expect(body).toContain('一部の投稿を取り込めていません');
	} finally {
		app3.close();
		many.close();
	}
}, 180_000);

it('インストールの state が一致しないと接続しない', async () => {
	// state 検証が無いと、攻撃者のインストールを他人のアカウントへ結び付けられる
	const other = new Client(app.origin);
	await other.post('/auth/e2e', { secret: E2E_SECRET, email: 'nostate@example.com' });

	const res = await other.get('/connect/github/callback?state=forged&installation_id=9999');
	expect(res.location).toBe('/connect?github_error=state');

	const db = new Database(app.dbPath, { readonly: true });
	const count = db.query("SELECT COUNT(*) AS n FROM source_credentials WHERE kind = 'github'").get();
	db.close();
	expect((count as { n: number }).n).toBe(1); // 最初のユーザーの1件だけ
});

it('同じソースに複数の接続を持てる（掛け持ちの常駐先ごとの Slack）', async () => {
	// 常駐先が2つある想定。ワークスペースごとに別トークンを貼る。
	const twoWs = startSlackStub([at(9, 0)], 1, [
		{ token: 'xoxp-e2e-b', teamId: 'T_E2E_B', teamName: 'E2E 常駐先B', timestamps: [at(19, 0)] }
	]);
	const app2 = await startApp({
		SLACK_API_BASE: twoWs.url,
		E2E_LOGIN_SECRET: E2E_SECRET,
		ENFORCE_PLAN_LIMITS: 'false'
	});

	try {
		const c2 = new Client(app2.origin);
		await c2.post('/auth/e2e', { secret: E2E_SECRET, email: 'multi@example.com' });
		await c2.post('/connect?/slack', { token: 'xoxp-e2e-a' }); // 既定のワークスペース
		await c2.post('/connect?/slack', { token: 'xoxp-e2e-b' });

		const db = new Database(app2.dbPath, { readonly: true });
		const keys = () =>
			db
				.query("SELECT external_key FROM source_credentials WHERE kind = 'slack' ORDER BY external_key")
				.all()
				.map((r) => (r as { external_key: string }).external_key);
		expect(keys()).toEqual(['T_E2E', 'T_E2E_B']);

		// 両方のワークスペースの活動が1つの稼働表に入る（9:00 と 19:00）
		const res = await c2.get(`/reports/${targetMonth}`);
		const body = text(res.html);
		expect(body).toContain('Slack: 2件');
		const row = tableRows(res.html)[0];
		expect(row[1]).toBe('8:56');
		expect(row[2]).toBe('19:04');

		// 同じワークスペースのトークンを貼り直しても増えない（更新になる）
		await c2.post('/connect?/slack', { token: 'xoxp-e2e-b' });
		expect(keys()).toEqual(['T_E2E', 'T_E2E_B']);

		// 片方だけ解除できる
		const connect = await c2.get('/connect');
		const id = connect.html.match(/name="id" value="([^"]+)"/)?.[1];
		expect(id).toBeTruthy();
		await c2.post('/connect?/disconnect', { kind: 'slack', id: id! });
		expect(keys().length).toBe(1);

		db.close();
	} finally {
		app2.close();
		twoWs.close();
	}
}, 180_000);

it('GitHub だけでも稼働表が作れる（Slack を特別扱いしない）', async () => {
	const gh = startGithubStub([iso(10, 0), iso(16, 0)]);
	const app4 = await startApp({
		GITHUB_API_BASE: gh.url,
		E2E_LOGIN_SECRET: E2E_SECRET,
		...githubAppEnv(),
		ENFORCE_PLAN_LIMITS: 'false'
	});

	try {
		const c4 = new Client(app4.origin);
		await c4.post('/auth/e2e', { secret: E2E_SECRET, email: 'ghonly@example.com' });

		// 接続前はトップで接続を促され、稼働表は作れない
		expect(text((await c4.get('/')).html)).toContain('まずサービスを1つ接続してください');
		expect((await c4.get(`/reports/${targetMonth}`)).location).toBe('/connect');

		await installGithubApp(c4);

		// 接続後はトップに月の選択が出て、稼働表も出る
		expect(text((await c4.get('/')).html)).not.toContain('まずサービスを1つ接続してください');

		const res = await c4.get(`/reports/${targetMonth}`);
		expect(res.status).toBe(200);
		const body = text(res.html);
		expect(body).toContain(`${targetMonth} の稼働表`);
		expect(body).toContain('GitHub: 2件');
		expect(body).toContain('Slack: 未接続');

		// コミットは作業の「区切り」なので、開始が手前に大きく伸びる（10:00 の 45 分前）
		const row = tableRows(res.html)[0];
		expect(row[0]).toBe(`${targetMonth}-10`);
		expect(row[1]).toBe('9:15');
		expect(row[2]).toBe('16:04');
		// 2セッション × (手前45分 + 後ろ3.75分) = 1:38。
		// 前後7.5分ずつだった頃は 0:30 しか出ず、コミットの回数以上の情報が無かった。
		expect(row[4]).toBe('1:38');
	} finally {
		app4.close();
		gh.close();
	}
}, 180_000);

it('生成に使うソースを選べる（既定は全選択、外したものは集計に入らない）', async () => {
	// このファイルの前半で共有スタブを止めているので、この検証は専用に立てる
	const sl = startSlackStub([at(9, 0)]);
	const gh = startGithubStub([iso(15, 0), iso(16, 0)]);
	const app5 = await startApp({
		SLACK_API_BASE: sl.url,
		GITHUB_API_BASE: gh.url,
		E2E_LOGIN_SECRET: E2E_SECRET,
		...githubAppEnv(),
		ENFORCE_PLAN_LIMITS: 'false'
	});

	try {
		const c5 = new Client(app5.origin);
		await c5.post('/auth/e2e', { secret: E2E_SECRET, email: 'pick@example.com' });
		await c5.post('/connect?/slack', { token: 'xoxp-e2e' });
		await installGithubApp(c5);

		// 既定は全選択
		expect(text((await c5.get(`/reports/${targetMonth}`)).html)).toContain('活動イベント 3件');

		// Slack を外す（チェックの付いたものだけが src で送られてくる形）
		const withoutSlack = text((await c5.get(`/reports/${targetMonth}?srcset=1&src=github`)).html);
		expect(withoutSlack).toContain('Slack: 除外');
		expect(withoutSlack).toContain('GitHub: 2件');
		expect(withoutSlack).toContain('活動イベント 2件');

		// 逆に Slack だけ
		const onlySlack = text((await c5.get(`/reports/${targetMonth}?srcset=1&src=slack`)).html);
		expect(onlySlack).toContain('GitHub: 除外');
		expect(onlySlack).toContain('活動イベント 1件');

		// 全部外したら「活動が無い」ではなく、選ばれていない旨を出す
		const none = text((await c5.get(`/reports/${targetMonth}?srcset=1`)).html);
		expect(none).toContain('使う連携が1つも選ばれていません');
		expect(none).not.toContain('この月の活動が見つかりませんでした');

		// srcset が無ければ従来どおり全選択（既存の URL を壊さない）
		expect(text((await c5.get(`/reports/${targetMonth}?src=github`)).html)).toContain(
			'活動イベント 3件'
		);
	} finally {
		app5.close();
		sl.close();
		gh.close();
	}
}, 180_000);

it('接続単位で絞れる（常駐先ごとの稼働表）', async () => {
	// A社ワークスペースは 9:00、B社ワークスペースは 19:00 に活動。
	const ws = startSlackStub([at(9, 0)], 1, [
		{ token: 'xoxp-b', teamId: 'T_B', teamName: 'B社ワークスペース', timestamps: [at(19, 0)] }
	]);
	const app7 = await startApp({
		SLACK_API_BASE: ws.url,
		E2E_LOGIN_SECRET: E2E_SECRET,
		ENFORCE_PLAN_LIMITS: 'false'
	});

	try {
		const c7 = new Client(app7.origin);
		await c7.post('/auth/e2e', { secret: E2E_SECRET, email: 'client@example.com' });
		await c7.post('/connect?/slack', { token: 'xoxp-a' });
		await c7.post('/connect?/slack', { token: 'xoxp-b' });

		const db = new Database(app7.dbPath, { readonly: true });
		const ids = db
			.query("SELECT id FROM source_credentials WHERE kind = 'slack' ORDER BY external_key")
			.all()
			.map((r) => (r as { id: string }).id);
		db.close();
		expect(ids).toHaveLength(2); // T_B, T_E2E の順

		// 既定は両方入る
		const both = tableRows((await c7.get(`/reports/${targetMonth}`)).html)[0];
		expect(both[1]).toBe('8:56');
		expect(both[2]).toBe('19:04');

		// B社ぶんだけ（external_key 順で先頭が T_B）
		const onlyB = await c7.get(`/reports/${targetMonth}?connset=1&conn=${ids[0]}`);
		const rowB = tableRows(onlyB.html)[0];
		expect(rowB[1]).toBe('18:56');
		expect(rowB[2]).toBe('19:04');
		// 一部の連携だけを使ったことが分かる
		expect(text(onlyB.html)).toContain('1/2 連携');

		// A社ぶんだけ
		const rowA = tableRows((await c7.get(`/reports/${targetMonth}?connset=1&conn=${ids[1]}`)).html)[0];
		expect(rowA[1]).toBe('8:56');
		expect(rowA[2]).toBe('9:04');
	} finally {
		app7.close();
		ws.close();
	}
}, 180_000);

it('深夜まで働いた日が2日に割れない（稼働日は 5:00 始まり）', async () => {
	/** 対象月の指定日、JST の時刻から epoch 秒 */
	const on = (d: number, h: number, m: number) => Date.UTC(year, month - 1, d, h - 9, m) / 1000;

	// 10日の 22:00 と、日付をまたいだ 11日の 1:00。実データで壊れていた形。
	const sl = startSlackStub([on(10, 22, 0), on(11, 1, 0)]);
	const app6 = await startApp({
		SLACK_API_BASE: sl.url,
		E2E_LOGIN_SECRET: E2E_SECRET,
		ENFORCE_PLAN_LIMITS: 'false'
	});

	try {
		const c6 = new Client(app6.origin);
		await c6.post('/auth/e2e', { secret: E2E_SECRET, email: 'midnight@example.com' });
		await c6.post('/connect?/slack', { token: 'xoxp-e2e' });

		const rows = tableRows((await c6.get(`/reports/${targetMonth}`)).html);

		// 1行にまとまり、24時を超えた時刻は 25:04 のように続けて表示される
		expect(rows).toHaveLength(1);
		expect(rows[0][0]).toBe(`${targetMonth}-10`);
		expect(rows[0][1]).toBe('21:56');
		expect(rows[0][2]).toBe('25:04');

		// 暦日で切ると翌日の 0:56 開始という別行になってしまう
		const calendar = tableRows(
			(await c6.get(`/reports/${targetMonth}?dayStart=0`)).html
		);
		expect(calendar).toHaveLength(2);
		expect(calendar[1][0]).toBe(`${targetMonth}-11`);
		expect(calendar[1][1]).toBe('0:56');
	} finally {
		app6.close();
		sl.close();
	}
}, 180_000);

it('その日の作業の材料を出す（見出しだけ・本文は取らない）', async () => {
	const sl = startSlackStub([at(9, 0)]);
	const gh = startGithubStub([iso(15, 0)]);
	const app8 = await startApp({
		SLACK_API_BASE: sl.url,
		GITHUB_API_BASE: gh.url,
		E2E_LOGIN_SECRET: E2E_SECRET,
		...githubAppEnv(),
		ENFORCE_PLAN_LIMITS: 'false'
	});

	try {
		const c8 = new Client(app8.origin);
		await c8.post('/auth/e2e', { secret: E2E_SECRET, email: 'notes@example.com' });
		await c8.post('/connect?/slack', { token: 'xoxp-e2e' });
		await installGithubApp(c8);

		const res = await c8.get(`/reports/${targetMonth}`);
		const body = text(res.html);

		// 既定は案件ごと（リポジトリ名・チャンネル名）。コミットメッセージは出さない。
		const row = tableRows(res.html)[0];
		expect(row[6]).toContain('#e2e-general');
		expect(row[6]).toContain('worklog');
		expect(row[6]).not.toContain('E2E のコミット1');

		// **本文は取らない。** コミットメッセージの2行目以降はどの粒度でも出さない
		expect(body).not.toContain('本文は表に出さない');

		// 1件ずつに切り替えるとコミットメッセージが出る
		const detail = await c8.get(`/reports/${targetMonth}?notes=detail`);
		expect(tableRows(detail.html)[0][6]).toContain('worklog: E2E のコミット1');
		expect(text(detail.html)).not.toContain('本文は表に出さない');
	} finally {
		app8.close();
		sl.close();
		gh.close();
	}
}, 180_000);

it('DM は相手のユーザー ID や名前ではなく「DM」としてまとめる', async () => {
	// **本物が返す形。** DM の name はチャンネル名ではなく相手のユーザー ID で、
	// 複数人 DM は相手の名前がそのまま入る。
	const sl = startSlackStub(
		[at(9, 0), at(9, 10), at(9, 20), at(9, 30)],
		1,
		[],
		[
			{ name: 'e2e-general' },
			{ name: 'U0ATRHK2ZL3', is_im: true },
			{ name: 'U035PNSN9T6' }, // フラグが付かない応答もある
			{ name: 'mpdm-s.tanaka--t.suzuki--1', is_mpim: true }
		]
	);
	const appDm = await startApp({
		SLACK_API_BASE: sl.url,
		E2E_LOGIN_SECRET: E2E_SECRET,
		ENFORCE_PLAN_LIMITS: 'false'
	});

	try {
		const cDm = new Client(appDm.origin);
		await cDm.post('/auth/e2e', { secret: E2E_SECRET, email: 'dm@example.com' });
		await cDm.post('/connect?/slack', { token: 'xoxp-e2e' });

		const res = await cDm.get(`/reports/${targetMonth}`);
		const notes = tableRows(res.html)[0][6];

		// 相手が誰かは運ばない。稼働表は提出する書類なので、他人の名前を載せない
		expect(notes).not.toContain('U0ATRHK2ZL3');
		expect(notes).not.toContain('U035PNSN9T6');
		expect(notes).not.toContain('s.tanaka');
		// 2件の DM は1行にまとまる（DM は案件ではないので分けても読めない）
		expect(notes).toContain('DM 2件');
		expect(notes).toContain('グループDM');
		// 公開チャンネルはそのまま
		expect(notes).toContain('#e2e-general');
	} finally {
		appDm.close();
		sl.close();
	}
}, 180_000);

it('Jira を接続でき、変更履歴が集計に入る', async () => {
	// Jira の日時は ISO にオフセットが付く形で返る
	const jiraTime = (h: number, m: number) =>
		new Date(at(h, m) * 1000).toISOString().replace('Z', '+0000');

	for (const legacy of [false, true]) {
		const jira = startJiraStub([jiraTime(14, 0), jiraTime(14, 30)], legacy);
		const app9 = await startApp({
			E2E_LOGIN_SECRET: E2E_SECRET,
			ENFORCE_PLAN_LIMITS: 'false'
		});

		try {
			const c9 = new Client(app9.origin);
			await c9.post('/auth/e2e', { secret: E2E_SECRET, email: `jira${legacy}@example.com` });
			const saved = await c9.post('/connect?/jira', {
				url: jira.url,
				email: 'me@example.com',
				apiToken: 'jira-token',
				projects: ''
			});
			// alert-error は daisyUI の CSS 定義にも出るので、可視の文言で判定する
			expect(text(saved.html)).toContain('接続しました');

			const res = await c9.get(`/reports/${targetMonth}`);
			const body = text(res.html);
			expect(body).toContain('Jira: 2件');
			// 接続の表示はサイトの URL。個人名（表示名）は保存していない
			expect(text(saved.html)).toContain(jira.url);
			expect(text(saved.html)).not.toContain('E2E Jira');

			const row = tableRows(res.html)[0];
			expect(row[1]).toBe('13:45'); // 14:00 の 15 分前（チケット系のバッファ）
			expect(row[2]).toBe('14:34');
			// **課題が作業の単位。** プロジェクト名だけでは「その日なにをしたか」にならない。
			// どのソースの記録かも分かるようにソース名を頭に付ける。
			expect(row[6]).toContain('Jira ログイン画面の改修');
			expect(row[6]).not.toContain('E2E プロジェクト');

			const detail = tableRows((await c9.get(`/reports/${targetMonth}?notes=detail`)).html)[0];
			expect(detail[6]).toContain('E2E-1: ログイン画面の改修');
		} finally {
			app9.close();
			jira.close();
		}
	}
}, 300_000);

it('稼働日の始まりを時刻で指定できる（分の数値も従来どおり通る）', async () => {
	const on = (d: number, h: number, m: number) => Date.UTC(year, month - 1, d, h - 9, m) / 1000;
	const sl = startSlackStub([on(10, 22, 0), on(11, 1, 0)]);
	const app10 = await startApp({
		SLACK_API_BASE: sl.url,
		E2E_LOGIN_SECRET: E2E_SECRET,
		ENFORCE_PLAN_LIMITS: 'false'
	});

	try {
		const c10 = new Client(app10.origin);
		await c10.post('/auth/e2e', { secret: E2E_SECRET, email: 'daystart@example.com' });
		await c10.post('/connect?/slack', { token: 'xoxp-e2e' });

		// 画面は <input type="time"> なので "05:00" が飛んでくる
		expect(tableRows((await c10.get(`/reports/${targetMonth}?dayStart=05:00`)).html)).toHaveLength(1);
		// 既存のリンクを壊さないよう、分の数値も受ける
		expect(tableRows((await c10.get(`/reports/${targetMonth}?dayStart=300`)).html)).toHaveLength(1);
		// 0:00 なら暦日どおり2行
		expect(tableRows((await c10.get(`/reports/${targetMonth}?dayStart=00:00`)).html)).toHaveLength(2);

		// 保存も時刻の形で通る
		const save = await c10.post('/settings/defaults', {
			next: `/reports/${targetMonth}`,
			break: '45',
			perMsg: '15',
			tz: 'Asia/Tokyo',
			dayStart: '00:00'
		});
		expect(save.status).toBe(303);
		expect(tableRows((await c10.get(`/reports/${targetMonth}`)).html)).toHaveLength(2);
	} finally {
		app10.close();
		sl.close();
	}
}, 180_000);

it('Jira を OAuth で接続できる（リフレッシュトークンの更新も追随する）', async () => {
	const jiraTime = (h: number, m: number) =>
		new Date(at(h, m) * 1000).toISOString().replace('Z', '+0000');

	const jira = startJiraOAuthStub([jiraTime(14, 0), jiraTime(14, 30)]);
	const app11 = await startApp({
		E2E_LOGIN_SECRET: E2E_SECRET,
		JIRA_AUTH_BASE: jira.url,
		JIRA_CLOUD_API_BASE: jira.url,
		JIRA_CLIENT_ID: 'e2e-jira-client',
		JIRA_CLIENT_SECRET: 'e2e-jira-secret',
		ENFORCE_PLAN_LIMITS: 'false'
	});

	try {
		const c11 = new Client(app11.origin);
		await c11.post('/auth/e2e', { secret: E2E_SECRET, email: 'jiraoauth@example.com' });

		// 認可の往復。state はクッキーで照合する（本番と同じ経路）
		const start = await c11.get('/connect/jira/install');
		expect(start.location).toContain('/authorize');
		const state = c11.cookie('worklog_jira_state');
		expect(state).toBeTruthy();

		const back = await c11.get(`/connect/jira/callback?state=${state}&code=e2e-code`);
		expect(back.location).toBe('/connect?jira=connected');

		const connect = text((await c11.get('/connect')).html);
		expect(connect).toContain('E2E サイト');

		// cloudId を external_key にしている
		const db = new Database(app11.dbPath, { readonly: true });
		const row = db
			.query("SELECT external_key FROM source_credentials WHERE kind = 'jira'")
			.get() as { external_key: string };
		db.close();
		expect(row.external_key).toBe('cloud-e2e');

		const res = await c11.get(`/reports/${targetMonth}`);
		expect(text(res.html)).toContain('Jira: 2件');
		expect(tableRows(res.html)[0][1]).toBe('13:45');

		// 生成のたびにトークンを取り直し、ローテーション後も繋がり続ける
		const before = jira.issuedTokens();
		expect(text((await c11.get(`/reports/${targetMonth}?tz=Asia/Tokyo`)).html)).toContain(
			'Jira: 2件'
		);
		expect(jira.issuedTokens()).toBeGreaterThan(before);

		// state が違えば弾く
		const forged = await c11.get('/connect/jira/callback?state=wrong&code=x');
		expect(forged.location).toBe('/connect?jira_error=state');
	} finally {
		app11.close();
		jira.close();
	}
}, 180_000);

it('Jira の接続に個人を識別する値を保存しない', async () => {
	const jira = startJiraOAuthStub([]);
	const app12 = await startApp({
		E2E_LOGIN_SECRET: E2E_SECRET,
		JIRA_AUTH_BASE: jira.url,
		JIRA_CLOUD_API_BASE: jira.url,
		JIRA_CLIENT_ID: 'e2e-jira-client',
		JIRA_CLIENT_SECRET: 'e2e-jira-secret',
		ENFORCE_PLAN_LIMITS: 'false'
	});

	try {
		const c12 = new Client(app12.origin);
		await c12.post('/auth/e2e', { secret: E2E_SECRET, email: 'nopii@example.com' });
		await c12.get('/connect/jira/install');
		const state = c12.cookie('worklog_jira_state');
		await c12.get(`/connect/jira/callback?state=${state}&code=e2e-code`);

		const db = new Database(app12.dbPath, { readonly: true });
		const meta = (
			db.query("SELECT meta FROM source_credentials WHERE kind = 'jira'").get() as {
				meta: string;
			}
		).meta;
		db.close();

		// accountId も本人の表示名も保存していない（生成のたびに /myself で取り直す）
		expect(meta).not.toContain('acct-e2e');
		expect(meta).not.toContain('accountId');
		expect(meta).not.toContain('E2E Jira');
		// 保存しているのはサイトの情報と絞り込みだけ
		expect(JSON.parse(meta)).toEqual({
			auth: 'oauth',
			baseUrl: 'https://e2e.atlassian.net',
			siteName: 'E2E サイト',
			cloudId: JIRA_CLOUD_ID,
			projects: []
		});
	} finally {
		app12.close();
		jira.close();
	}
}, 180_000);

it('エラーを Mattermost に通知する（資格情報は伏せる）', async () => {
	const rc = startMattermostStub();
	// コミット取得だけ 401 を返すスタブ
	const gh = startGithubStub([], true);
	const app13 = await startApp({
		GITHUB_API_BASE: gh.url,
		E2E_LOGIN_SECRET: E2E_SECRET,
		MATTERMOST_WEBHOOK_URL: rc.hookUrl,
		...githubAppEnv(),
		ENFORCE_PLAN_LIMITS: 'false'
	});

	try {
		const c13 = new Client(app13.origin);
		await c13.post('/auth/e2e', { secret: E2E_SECRET, email: 'notify@example.com' });
		await installGithubApp(c13);

		// 生成するとソースの取得に失敗する
		await c13.get(`/reports/${targetMonth}`);

		// 登録の通知が先に届くので、届いた中から探す
		const got = await rc.wait(2);
		expect(JSON.stringify(got)).toContain('新規登録');

		const err = got.find((m) => JSON.stringify(m).includes('ソースの取得に失敗'));
		expect(err).toBeDefined();

		const body = JSON.stringify(err);
		expect(body).toContain('github');
		// 通知に資格情報が混ざらない
		expect(body).not.toMatch(/gh[pousr]_[A-Za-z0-9]+/);
		expect(body).not.toContain('Bearer ghs_');

		// メールアドレスはそのまま流さない
		expect(JSON.stringify(got)).not.toContain('notify@example.com');
		expect(JSON.stringify(got)).toContain('***@example.com');

		// 同じ内容のエラーは連投しない（10分に1回まで）
		const before = rc.received().length;
		await c13.get(`/reports/${targetMonth}?tz=UTC`);
		await Bun.sleep(300);
		expect(rc.received().length).toBe(before);
	} finally {
		app13.close();
		gh.close();
		rc.close();
	}
}, 180_000);

it('到達率を毎朝1通だけ通知する（動きが無い日は送らない）', async () => {
	const rc = startMattermostStub();
	const app14 = await startApp({
		E2E_LOGIN_SECRET: E2E_SECRET,
		MATTERMOST_WEBHOOK_URL: rc.hookUrl,
		// 時刻に依存させない。0時以降＝常に送信対象になる
		DIGEST_HOUR: '0',
		DIGEST_TZ: 'UTC'
	});

	try {
		const c14 = new Client(app14.origin);
		await c14.get('/');

		const first = await rc.wait(1);
		const digest = first.find((m) => JSON.stringify(m).includes('到達率'));
		expect(digest).toBeDefined();
		// 登録が0なので「出し先の問題」と言う
		expect(JSON.stringify(digest)).toContain('出し先の問題');

		// 同じ日に何度アクセスしても2通目は来ない
		const before = rc.received().length;
		await c14.get('/');
		await c14.get('/pricing');
		await Bun.sleep(300);
		expect(rc.received().length).toBe(before);
	} finally {
		app14.close();
		rc.close();
	}
}, 180_000);

it('連携の要望を通知する（本文と、伏せた送信者）', async () => {
	const rc = startMattermostStub();
	const app15 = await startApp({
		E2E_LOGIN_SECRET: E2E_SECRET,
		MATTERMOST_WEBHOOK_URL: rc.hookUrl,
		// ダイジェストを混ぜない（この時間帯だと起動直後に1通飛ぶ）
		DIGEST_HOUR: '23',
		DIGEST_TZ: 'UTC'
	});

	try {
		const c15 = new Client(app15.origin);
		await c15.post('/auth/e2e', { secret: E2E_SECRET, email: 'want@example.com' });
		await c15.post('/connect?/sourceRequest', { body: 'Chatwork を繋ぎたい' });

		const got = await rc.wait(2);
		const req = got.find((m) => JSON.stringify(m).includes('連携の要望'));
		expect(req).toBeDefined();

		const body = JSON.stringify(req);
		expect(body).toContain('Chatwork を繋ぎたい');
		// 送信者はそのまま流さない
		expect(body).not.toContain('want@example.com');
		expect(body).toContain('***@example.com');
	} finally {
		app15.close();
		rc.close();
	}
}, 180_000);

it('Slack を OAuth で接続できる（トークンを貼らずに2クリック）', async () => {
	const sl = startSlackStub([at(9, 0)]);
	const app = await startApp({
		SLACK_API_BASE: sl.url,
		SLACK_CLIENT_ID: 'slack-client-id',
		SLACK_CLIENT_SECRET: 'slack-client-secret',
		E2E_LOGIN_SECRET: E2E_SECRET,
		ENFORCE_PLAN_LIMITS: 'false'
	});

	try {
		const c = new Client(app.origin);
		await c.post('/auth/e2e', { secret: E2E_SECRET, email: 'slack-oauth@example.com' });

		// install は Slack の認可画面へ送る。ユーザートークン用の user_scope が要点
		// （scope に書くと bot 用になり、search.messages が使えないアプリになる）
		const start = await c.get('/connect/slack/install');
		expect(start.location).toStartWith('https://slack.com/oauth/v2/authorize?');
		expect(start.location).toContain('user_scope=search%3Aread');

		// state 不一致は他人の認可を結び付けられる経路なので必ず弾く
		const forged = await c.get('/connect/slack/callback?code=x&state=wrong');
		expect(forged.location).toBe('/connect?slack_error=state');

		const cb = await connectSlackOAuth(c);
		expect(cb.location).toBe('/connect?slack=connected');

		// 手動貼り付けと同じ形で保存されている（kind も external_key も共通）
		const db = new Database(app.dbPath, { readonly: true });
		const row = db
			.query("SELECT kind, external_key FROM source_credentials WHERE kind = 'slack'")
			.get() as { kind: string; external_key: string };
		db.close();
		expect(row.external_key).toBe('T_E2E');

		// 稼働表も普通に作れる
		const body = text((await c.get(`/reports/${targetMonth}`)).html);
		expect(body).toContain('Slack: 1件');
	} finally {
		app.close();
		sl.close();
	}
}, 180_000);

it('Google ドライブ: 編集の期間から稼働時刻を取る', async () => {
	// 稼働日の始まりは 5:00 なので、同じ日に入れるには 5:00 以降にする
	const google = startGoogleStub(
		[
			// まとめられた編集は期間で返る。開始と終了の両方が稼働時刻になる
			{ start: `${targetMonth}-10T06:00:00.000Z`, end: `${targetMonth}-10T08:30:00.000Z` },
			// 1点の活動
			{ start: `${targetMonth}-10T10:00:00.000Z` },
			// 他人の操作は数えない
			{ start: `${targetMonth}-11T09:00:00.000Z`, mine: false }
		],
		// 共有ドライブ側も見に行く（マイドライブだけだと常駐先の資料が丸ごと落ちる）
		{ shared: [{ start: `${targetMonth}-10T11:00:00.000Z`, title: '常駐先の議事録' }] }
	);
	const appG = await startApp({
		E2E_LOGIN_SECRET: E2E_SECRET,
		ENFORCE_PLAN_LIMITS: 'false',
		...google.env()
	});

	try {
		const c = new Client(appG.origin);
		await c.post('/auth/e2e', { secret: E2E_SECRET, email: 'drive@example.com' });

		const cb = await connectGoogleApp(c);
		expect(cb.location).toBe('/connect?google=connected');
		expect(text((await c.get('/connect?google=connected')).html)).toContain('接続しました');
		// 接続済みとして並ぶ（見出しはアカウントのメール）
		expect(text((await c.get('/connect')).html)).toContain('drive@example.com');

		const html = (await c.get(`/reports/${targetMonth}?tz=UTC`)).html;
		const rows = tableRows(html);
		const day = rows.find((r) => r.join(' ').includes(`${targetMonth}-10`));
		expect(day).toBeDefined();
		// 6:00 から、共有ドライブの 11:00 まで。イベントは4点
		// （6:00 / 8:30 / 10:00 / 共有ドライブの 11:00）で、表示はバッファ込み
		expect(day!.join(' ')).toContain('5:45');
		expect(day!.join(' ')).toContain('11:04');
		expect(day!).toContain('4');
		// 共有ドライブのファイル名も作業の材料として出る
		expect(day!.join(' ')).toContain('Google ドライブ');
		expect(rows.some((r) => r.join(' ').includes(`${targetMonth}-11`))).toBe(false);

		// リフレッシュトークンはローテーションしないので、保存し直していない
		expect(google.refreshCount()).toBeGreaterThan(0);
	} finally {
		appG.close();
		google.close();
	}
}, 180_000);

it('Google ドライブ: 期限切れは黙って0件にせず、繋ぎ直しを促す', async () => {
	const fresh = startGoogleStub([{ start: `${targetMonth}-10T01:00:00.000Z` }]);
	const appG = await startApp({
		E2E_LOGIN_SECRET: E2E_SECRET,
		ENFORCE_PLAN_LIMITS: 'false',
		...fresh.env()
	});

	try {
		const c = new Client(appG.origin);
		await c.post('/auth/e2e', { secret: E2E_SECRET, email: 'expired@example.com' });
		await connectGoogleApp(c);
		fresh.close();

		// 7日たった状態のスタブを同じポートで立て直せないので、
		// 失効するスタブへ向けたアプリを別に立てて同じ経路を通す
		const dead = startGoogleStub([], { expired: true });
		const appDead = await startApp({
			E2E_LOGIN_SECRET: E2E_SECRET,
			ENFORCE_PLAN_LIMITS: 'false',
			...dead.env()
		});
		try {
			const c2 = new Client(appDead.origin);
			await c2.post('/auth/e2e', { secret: E2E_SECRET, email: 'expired@example.com' });
			// 認可自体は通る（失効するのはリフレッシュのとき）
			await connectGoogleApp(c2);

			const html = (await c2.get(`/reports/${targetMonth}?tz=UTC`)).html;
			expect(text(html)).toContain('期限が切れています');
			expect(text(html)).toContain('繋ぎ直して');
		} finally {
			appDead.close();
			dead.close();
		}
	} finally {
		appG.close();
	}
}, 240_000);

it('連携に失敗したら通知する（入力した資格情報は流さない）', async () => {
	const mm = startMattermostStub();
	// 鍵が違う状態を作る（OpenProject は 401 を返す）
	const op = Bun.serve({ port: 0, fetch: () => new Response('unauthorized', { status: 401 }) });
	const base = `http://localhost:${op.port}`;

	const appF = await startApp({
		E2E_LOGIN_SECRET: E2E_SECRET,
		OPENPROJECT_API_BASE: base,
		MATTERMOST_WEBHOOK_URL: mm.hookUrl,
		// ダイジェストを混ぜない
		DIGEST_HOUR: '23',
		DIGEST_TZ: 'UTC'
	});

	try {
		const c = new Client(appF.origin);
		await c.post('/auth/e2e', { secret: E2E_SECRET, email: 'ng@example.com' });
		await c.post('/connect?/openproject', {
			url: base,
			apiKey: 'wrong-secret-key-value',
			projects: ''
		});

		const got = await mm.wait(1);
		const notice = got.find((m) => JSON.stringify(m).includes('連携に失敗'));
		expect(notice).toBeDefined();

		const body = JSON.stringify(notice);
		expect(body).toContain('openproject');
		// 入力した鍵も本人のメールもそのままは流さない
		expect(body).not.toContain('wrong-secret-key-value');
		expect(body).not.toContain('ng@example.com');
		expect(body).toContain('***@example.com');

		// 同じ失敗を繰り返しても連投しない
		const before = mm.received().length;
		await c.post('/connect?/openproject', {
			url: base,
			apiKey: 'wrong-secret-key-value',
			projects: ''
		});
		await Bun.sleep(400);
		expect(mm.received().length).toBe(before);
	} finally {
		appF.close();
		op.stop(true);
		mm.close();
	}
}, 180_000);

it('GitHub: その期間に push されていないリポジトリは見に行かない', async () => {
	const targets: string[] = [];
	const month = targetMonth;
	const gh = Bun.serve({
		port: 0,
		fetch(req) {
			const url = new URL(req.url);
			if (url.pathname === '/app/installations/4242/access_tokens') {
				return Response.json({ token: 'ghs_e2e' }, { status: 201 });
			}
			if (url.pathname === '/installation/repositories') {
				return Response.json({
					repositories: [
						// 対象月より前に止まっているリポジトリ
						{ full_name: 'acme/old', pushed_at: '2020-01-01T00:00:00Z' },
						// 対象月に動いているリポジトリ
						{ full_name: 'acme/live', pushed_at: `${month}-15T00:00:00Z` }
					]
				});
			}
			const m = url.pathname.match(/^\/repos\/(.+)\/commits$/);
			if (m) {
				targets.push(m[1]);
				return Response.json([
					{ commit: { author: { date: `${month}-15T06:00:00Z` }, message: 'fix' } }
				]);
			}
			return new Response('not found', { status: 404 });
		}
	});

	const appG = await startApp({
		GITHUB_API_BASE: `http://localhost:${gh.port}`,
		E2E_LOGIN_SECRET: E2E_SECRET,
		ENFORCE_PLAN_LIMITS: 'false',
		...githubAppEnv()
	});
	try {
		const c = new Client(appG.origin);
		await c.post('/auth/e2e', { secret: E2E_SECRET, email: 'repos@example.com' });
		await installGithubApp(c);
		await c.get(`/reports/${month}?tz=UTC`);

		// 動いているほうだけ見る
		expect(targets).toContain('acme/live');
		expect(targets).not.toContain('acme/old');
	} finally {
		appG.close();
		gh.stop(true);
	}
}, 180_000);

it('OpenProject: 100件を超える活動でも生成が終わる（無限ループにならない）', async () => {
	// 本番で起きた形。活動が118件あり、API は pageSize と offset を無視して
	// **毎回その118件を返す**。「100件未満なら最後のページ」で判定していたので、
	// 同じページを取り続けて稼働表が永遠に返らなかった。
	const many = Array.from({ length: 118 }, (_, i) => iso(10, 6 + (i % 8)));
	const big = startOpenProjectStub(many);
	const appO = await startApp({
		OPENPROJECT_API_BASE: big.url,
		E2E_LOGIN_SECRET: E2E_SECRET,
		ENFORCE_PLAN_LIMITS: 'false'
	});

	try {
		const c = new Client(appO.origin);
		await c.post('/auth/e2e', { secret: E2E_SECRET, email: 'op-loop@example.com' });
		await c.post('/connect?/openproject', { url: big.url, apiKey: 'key', projects: '' });

		const html = (await c.get(`/reports/${targetMonth}?tz=UTC`)).html;
		expect(text(html)).toContain('OpenProject');
		// 活動は1回引けば足りる。何十回も叩いていたら終了条件が壊れている
		expect(big.activityCalls()).toBeLessThan(3);
	} finally {
		appO.close();
		big.close();
	}
}, 120_000);

describe('Plane', () => {
	const times = {
		activity: iso(11, 0),
		othersActivity: iso(11, 10),
		comment: iso(11, 30),
		assignedActivity: iso(12, 0),
		worklog: iso(12, 30),
		updated: iso(12, 45)
	};

	/** 接続して、その月の稼働表を引く。 */
	async function run(
		opts: Parameters<typeof startPlaneStub>[1],
		email: string,
		form: Partial<Record<'url' | 'workspace' | 'apiKey' | 'projects', string>> = {}
	) {
		const plane = startPlaneStub(times, opts);
		const appP = await startApp({ E2E_LOGIN_SECRET: E2E_SECRET, ENFORCE_PLAN_LIMITS: 'false' });
		const cp = new Client(appP.origin);
		await cp.post('/auth/e2e', { secret: E2E_SECRET, email });
		const saved = await cp.post('/connect?/plane', {
			url: plane.url,
			workspace: PLANE_WORKSPACE,
			apiKey: PLANE_KEY,
			projects: '',
			...form
		});
		const report = await cp.get(`/reports/${targetMonth}`);
		const detail = await cp.get(`/reports/${targetMonth}?notes=detail`);
		return {
			plane,
			appP,
			saved,
			report,
			detail,
			close: () => {
				appP.close();
				plane.close();
			}
		};
	}

	it('接続でき、活動・コメント・作業時間の記録が集計に入る', async () => {
		const r = await run({}, 'plane@example.com');
		try {
			expect(text(r.saved.html)).toContain('接続しました');
			// 接続の表示はインスタンスとワークスペース。本人の名前は出さない
			expect(text(r.saved.html)).toContain(`${r.plane.url}/${PLANE_WORKSPACE}`);
			expect(text(r.saved.html)).not.toContain('E2E Plane');

			const body = text(r.report.html);
			// 自分の活動 2件 + コメント 1件 + 作業時間 1件。他人の活動は入らない
			expect(body).toContain('Plane: 4件');

			const row = tableRows(r.report.html)[0];
			expect(row[0]).toBe(`${targetMonth}-10`);
			expect(row[1]).toBe('10:45'); // 11:00 の 15 分前（チケット系のバッファ）
			expect(row[2]).toBe('12:34'); // 作業時間の記録 12:30 の少しあと
			expect(row[6]).toContain('Plane ログイン画面の改修');
			expect(row[6]).not.toContain('E2E ウェブ');

			const detail = tableRows(r.detail.html)[0];
			expect(detail[6]).toContain('WEB-1: ログイン画面の改修');
			expect(detail[6]).toContain('WEB-3: 請求書の出力'); // 2ページ目・担当者として

			const reqs = r.plane.requests();
			// 他人の作業項目の活動は見に行かない。書庫のプロジェクトも読まない
			expect(reqs.some((p) => p.includes('/wi-2/'))).toBe(false);
			expect(reqs.some((p) => p.includes('proj-old'))).toBe(false);
			// 本文は頼まない（誰が・いつ だけ）
			const comments = reqs.find((p) => p.includes('/wi-1/comments/'));
			expect(comments).toContain('fields=actor');
			expect(reqs.find((p) => p.includes('/wi-1/activities/'))).toContain(
				'fields=actor,created_at'
			);
			// 更新が新しい順に読む（期間より古くなったら打ち切るため）
			expect(reqs.find((p) => p.includes('/proj-web/work-items/'))).toContain('order_by=-updated_at');
		} finally {
			r.close();
		}
	}, 120_000);

	it('接続に個人を識別する値を保存しない', async () => {
		const r = await run({}, 'plane-nopii@example.com', { url: '', workspace: '' });
		r.close();
		// URL が空なら保存しない
		expect(text(r.saved.html)).toContain('インスタンスの URL を入力してください');

		const r2 = await run({}, 'plane-nopii2@example.com', { projects: 'web' });
		try {
			const db = new Database(r2.appP.dbPath, { readonly: true });
			const row = db
				.query("SELECT meta, external_key FROM source_credentials WHERE kind = 'plane'")
				.get() as { meta: string; external_key: string };
			db.close();

			expect(row.meta).not.toContain(PLANE_ME);
			expect(row.meta).not.toContain('E2E Plane');
			expect(row.meta).not.toContain(PLANE_KEY);
			expect(JSON.parse(row.meta)).toEqual({
				baseUrl: r2.plane.url,
				workspace: PLANE_WORKSPACE,
				projects: ['web']
			});
			expect(row.external_key).toBe(`${r2.plane.url}/${PLANE_WORKSPACE}`);
			// 識別子の絞り込みは大文字小文字を問わない
			expect(text(r2.report.html)).toContain('Plane: 4件');
		} finally {
			r2.close();
		}
	}, 120_000);

	it('API キーやワークスペースが違えば接続しない', async () => {
		const bad = await run({}, 'plane-bad@example.com', { apiKey: 'wrong' });
		try {
			expect(text(bad.saved.html)).toContain('Plane の API キーが無効です');
		} finally {
			bad.close();
		}
		const noWs = await run({}, 'plane-nows@example.com', { workspace: 'nope' });
		try {
			expect(text(noWs.saved.html)).toContain('ワークスペース「nope」が見つからないか、参加していません');
		} finally {
			noWs.close();
		}
	}, 120_000);

	it('作業時間の記録が無い版（Community）では1回だけ確かめて、以後は叩かない', async () => {
		const r = await run({ worklogs: false }, 'plane-ce@example.com');
		try {
			expect(text(r.report.html)).toContain('Plane: 3件');
			// 生成2回（通常 + detail）で、それぞれ最初の1件だけ確かめる。並列なので数本までは許す
			const probes = r.plane.requests().filter((p) => p.includes('/worklogs/')).length;
			expect(probes).toBeLessThanOrEqual(6);
			expect(probes).toBeGreaterThan(0);
		} finally {
			r.close();
		}
	}, 120_000);

	it('/work-items/ が無い古い版は /issues/ で読む', async () => {
		const r = await run({ legacy: true }, 'plane-legacy@example.com');
		try {
			expect(text(r.report.html)).toContain('Plane: 4件');
			expect(r.plane.requests().some((p) => p.includes('/proj-web/issues/wi-1/activities/'))).toBe(
				true
			);
		} finally {
			r.close();
		}
	}, 120_000);

	it('レート制限の残りが 0 ならリセットまで待ってから続ける（429 を踏まない）', async () => {
		const r = await run({ rateLimit: true }, 'plane-rate@example.com');
		try {
			expect(text(r.saved.html)).toContain('接続しました');
			expect(text(r.report.html)).toContain('Plane: 4件');
			expect(r.plane.tooMany()).toBe(0);
		} finally {
			r.close();
		}
	}, 120_000);

	/**
	 * 12秒の打ち切りを越える Plane。画面と日報は途中で返して「取得中」と書くが、
	 * CSV の API は機械（kot-autofill）が打刻に使うので、待ちきるか 503 にする（docs/decisions/0018）。
	 */
	describe('12秒を越えるとき', () => {
		const SLOW_MS = 13_000;

		async function slowApp(email: string, extraEnv: Record<string, string> = {}) {
			const plane = startPlaneStub(times, { slowMs: SLOW_MS });
			const appP = await startApp({
				E2E_LOGIN_SECRET: E2E_SECRET,
				ENFORCE_PLAN_LIMITS: 'false',
				...extraEnv
			});
			const c = new Client(appP.origin);
			await c.post('/auth/e2e', { secret: E2E_SECRET, email });
			await c.post('/connect?/plane', {
				url: plane.url,
				workspace: PLANE_WORKSPACE,
				apiKey: PLANE_KEY,
				projects: ''
			});
			const issued = await c.post('/account?/apiKeyCreate');
			const key = issued.html.match(/wl_[A-Za-z0-9_-]{43}/)?.[0];
			if (!key) throw new Error(`キーが画面に出ていません (status ${issued.status})`);
			const api = () =>
				fetch(`${appP.origin}/api/reports/${targetMonth}.csv`, {
					headers: { Authorization: `Bearer ${key}` }
				});
			return {
				c,
				api,
				close: () => {
					appP.close();
					plane.close();
				}
			};
		}

		it('CSV の API は Plane を最後まで待ってから返す', async () => {
			const s = await slowApp('plane-slow-api@example.com');
			try {
				const t0 = Date.now();
				const res = await s.api();
				expect(res.status).toBe(200);
				// 画面の12秒で打ち切っていたら、活動の無い途中の CSV になる
				expect(Date.now() - t0).toBeGreaterThanOrEqual(SLOW_MS);
				const row = (await res.text()).trim().split('\n')[1].split(',');
				expect(row[0]).toBe(`${targetMonth}-10`);
				expect(row[1]).toBe('10:45');
				expect(row[2]).toBe('12:34');
			} finally {
				s.close();
			}
		}, 120_000);

		it('待ちきれなければ 503 と Retry-After。途中の CSV は返さない', async () => {
			const s = await slowApp('plane-slow-503@example.com', { REPORT_API_WAIT_MS: '2000' });
			try {
				const res = await s.api();
				expect(res.status).toBe(503);
				expect(res.headers.get('retry-after')).toBe('60');
				expect(res.headers.get('content-type')).toContain('application/json');
				expect(((await res.json()) as { error: string }).error).toContain('取得が終わっていません');
			} finally {
				s.close();
			}
		}, 120_000);

		it('日報は途中で返し、取り切れていないことを書く', async () => {
			const s = await slowApp('plane-slow-nippou@example.com');
			try {
				const body = text((await s.c.get(`/nippou?date=${targetMonth}-10`)).html);
				expect(body).toContain('Plane は時間内に取り切れませんでした');
			} finally {
				s.close();
			}
		}, 120_000);
	});
});
