import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import {
	Client,
	SLACK_TEAM,
	startApp,
	githubAppEnv,
	startSlackStub,
	tableRows,
	text,
	type App
} from './helpers';
import { addMonths, currentMonth, previousMonth } from '../src/lib/worklog/dates';
import { SOURCE_LABELS } from '../src/lib/sources';

/**
 * 主軸のテスト。ログインから稼働表の中身までを実サーバー越しに確認する。
 *
 * 稼働表の数字は Slack スタブが返すタイムスタンプで決まる。時刻の並びは月に依存しないので
 * 期待値（開始 9:23 / 終了 13:38 / 休憩 1:45 / 実働 2:30）はいつ走らせても同じ。
 */

const E2E_SECRET = 'e2e-secret';
const TZ_OFFSET = 9; // JST

const targetMonth = previousMonth(new Date(), 'Asia/Tokyo'); // Free の対象内
const [year, month] = targetMonth.split('-').map(Number);

/** 対象月の15日、JST の時刻から epoch 秒 */
const at = (h: number, m: number) => Date.UTC(year, month - 1, 15, h - TZ_OFFSET, m) / 1000;

// 午前(9:30-11:00) → 昼休み → 午後(13:00-13:30) の2セッション
const FIXTURE = [at(9, 30), at(10, 15), at(11, 0), at(13, 0), at(13, 30)];

// 画面の表は 日付 / 開始 / 終了 / 休憩 / 実働 / 件数 / 休憩時間帯 の7列
const EXPECTED = {
	date: `${targetMonth}-15`,
	start: '9:26',
	end: '13:34',
	breakTotal: '1:53',
	work: '2:15',
	events: '5',
	notes: 'Slack #e2e-general 5件', // 本文ではなくチャンネル名。作業の単位ごとにまとめて件数を出す
	breakRange: '11:04-12:56'
};

let app: App;
let stub: ReturnType<typeof startSlackStub>;

beforeAll(async () => {
	stub = startSlackStub(FIXTURE);
	app = await startApp({
		SLACK_API_BASE: stub.url,
		E2E_LOGIN_SECRET: E2E_SECRET,
		...githubAppEnv(),
		ENFORCE_PLAN_LIMITS: 'true'
	});
}, 120_000);

afterAll(() => {
	app?.close();
	stub?.close();
});

describe('未ログイン', () => {
	it('LP が出て、保護されたページはトップへ戻される', async () => {
		const c = new Client(app.origin);

		const lp = await c.get('/');
		expect(lp.status).toBe(200);
		// トップは入口の一覧。日報と稼働表の両方がその言葉で見える
		expect(text(lp.html)).toContain('日報、書かずに作れます');
		expect(text(lp.html)).toContain('先月の稼働表、今から作れます');
		// ホスト版の売り文句（料金・無料枠）は出さない
		expect(text(lp.html)).not.toContain('無料');
		expect(lp.html).not.toContain('/pricing');

		for (const path of ['/connect', '/account']) {
			const r = await c.get(path);
			expect(r.status).toBe(303);
			expect(r.location).toBe('/');
		}
	});

	it('規約とポリシーの雛形が開き、雛形だと分かる', async () => {
		const c = new Client(app.origin);
		for (const path of ['/terms', '/privacy']) {
			const res = await c.get(path);
			expect(res.status).toBe(200);
			expect(text(res.html)).toContain('これは雛形です');
			expect(text(res.html)).not.toContain('Stripe');
			expect(text(res.html)).not.toContain('Cloudflare');
		}
		// 課金・料金・特商法の口は無い
		for (const path of ['/pricing', '/legal', '/billing/checkout', '/billing/webhook']) {
			expect((await c.get(path)).status).toBe(404);
		}
	});
});

describe('Free ユーザーの一周', () => {
	let c: Client;
	beforeAll(() => {
		c = new Client(app.origin);
	});

	it('ログインすると接続を促される（特定のソースを指名しない）', async () => {
		const login = await c.post('/auth/e2e', { secret: E2E_SECRET, email: 'free@example.com' });
		expect(login.status).toBe(303);

		const home = await c.get('/');
		expect(text(home.html)).toContain('まずサービスを1つ接続してください');
	});

	it('不正なトークンは拒否される', async () => {
		const bot = await c.post('/connect?/slack', { token: 'xoxb-1234' });
		expect(text(bot.html)).toContain('ボットトークン(xoxb-)が貼られています');

		const junk = await c.post('/connect?/slack', { token: 'not-a-token' });
		expect(text(junk.html)).toContain('ユーザートークンは xoxp- で始まります');
	});

	it('Slack を接続できる', async () => {
		const res = await c.post('/connect?/slack', { token: 'xoxp-e2e-token' });
		expect(text(res.html)).not.toContain('エラー');

		const connect = await c.get('/connect');
		expect(text(connect.html)).toContain(SLACK_TEAM);
		expect(text(connect.html)).toContain('接続済み');
	});

	it('Free で2つ目の連携はサーバー側で拒否される', async () => {
		// 直前のテストで Slack を1つ繋いでいる。Free の上限はソース種別ではなく「数」。
		const start = await c.get('/connect/github/install');
		expect(start.location).toBe('/connect?github_error=pro');

		const res = await c.post('/connect?/gitlab', { url: 'https://gitlab.example', token: 'glpat' });
		expect(text(res.html)).toContain('繋げる連携は1つまで');

		const db = new Database(app.dbPath, { readonly: true });
		const kinds = db
			.query('SELECT kind FROM source_credentials ORDER BY kind')
			.all()
			.map((r) => (r as { kind: string }).kind);
		db.close();

		expect(kinds).toEqual(['slack']); // github は保存されていない
	});

	it('承認が要るかどうかがカードを開く前に分かる', async () => {
		const res = await c.get('/connect');
		const body = text(res.html);

		expect(body).toContain('会社のアカウントで使う場合');
		expect(body).toContain('管理者の承認は要りません');
		// 個人のキーで完結するものへ、同じページ内で飛べる
		for (const kind of ['gitlab', 'backlog', 'redmine', 'openproject', 'plane']) {
			expect(res.html).toContain(`href="#${kind}"`);
			expect(res.html).toContain(`<section id="${kind}"`);
		}
		// 承認になりうるものも、隠さず並べて飛べるようにする
		for (const kind of ['slack', 'github', 'jira', 'google']) {
			expect(res.html).toContain(`href="#${kind}"`);
			expect(res.html).toContain(`<section id="${kind}"`);
		}
	});

	it('連携画面を開いただけでは connect_view が入らない（先読み対策）', async () => {
		// hover の先読みでも load は走る。load で記録していた頃はそれが閲覧として残っていた。
		await c.get('/connect');

		const db = new Database(app.dbPath, { readonly: true });
		const n = db.query("SELECT COUNT(*) AS n FROM funnel_events WHERE event = 'connect_view'").get() as { n: number };
		db.close();

		expect(n.n).toBe(0);
	});

	it('到達率のイベントが記録される（連携のどこで止まったかを翌朝見るため）', async () => {
		// ブラウザは描画後に /connect/seen を叩く。ここではそれを直接呼ぶ。
		const seen = await c.post('/connect/seen', {});
		expect(seen.status).toBe(204);

		// ここまでのテストで /connect を開き、Slack の接続に成功している。
		// もう1回試すと Free の上限で弾かれる。これも到達率の上では「失敗」として残る。
		const bad = await c.post('/connect?/slack', { token: 'xoxb-bad' });
		expect(bad.status).toBe(403);

		const db = new Database(app.dbPath, { readonly: true });
		const rows = db
			.query('SELECT DISTINCT event, detail FROM funnel_events')
			.all() as { event: string; detail: string }[];
		db.close();

		const has = (event: string, detail: string) =>
			rows.some((r) => r.event === event && r.detail === detail);
		expect(has('connect_view', '')).toBe(true);
		expect(has('connect_attempt', 'slack')).toBe(true);
		expect(has('connect_success', 'slack')).toBe(true);
		expect(has('connect_error', 'slack')).toBe(true);
		// 入力値（トークン）は detail に入っていない
		expect(rows.every((r) => !r.detail.includes('xoxb'))).toBe(true);
	});

	it('連携ソースの要望を送れる（接続状況も一緒に記録される）', async () => {
		const empty = await c.post('/connect?/sourceRequest', { body: '   ' });
		expect(text(empty.html)).toContain('内容を入力してください');

		const ok = await c.post('/connect?/sourceRequest', { body: 'Jira を繋ぎたい' });
		expect(text(ok.html)).toContain('ありがとうございます');

		const db = new Database(app.dbPath, { readonly: true });
		const rows = db.query('SELECT body, connected FROM source_requests').all() as {
			body: string;
			connected: string;
		}[];
		db.close();

		expect(rows).toHaveLength(1); // 空送信は記録されていない
		expect(rows[0].body).toBe('Jira を繋ぎたい');
		expect(rows[0].connected).toBe('slack'); // この時点で繋いでいるのは Slack だけ
	});

	it('先月の稼働表が正しい数字で出る', async () => {
		const res = await c.get(`/reports/${targetMonth}`);
		expect(res.status).toBe(200);

		const body = text(res.html);
		expect(body).toContain(`${targetMonth} の稼働表`);
		expect(body).toContain('稼働 1日');
		expect(body).toContain(`実働 ${EXPECTED.work}`);
		expect(body).toContain(`休憩 ${EXPECTED.breakTotal}`);
		expect(body).toContain('活動イベント 5件');
		expect(body).toContain('Slack: 5件');

		const rows = tableRows(res.html);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toEqual([
			EXPECTED.date,
			EXPECTED.start,
			EXPECTED.end,
			EXPECTED.breakTotal,
			EXPECTED.work,
			EXPECTED.events,
			EXPECTED.notes,
			EXPECTED.breakRange,
			'日報' // 行ごとの日報の下書きボタン
		]);
	}, 30_000);

	it('日報は1日分だけ出る。過去の日も指定できる', async () => {
		const res = await c.get(`/nippou?date=${EXPECTED.date}`);
		expect(res.status).toBe(200);
		const body = text(res.html);
		expect(body).toContain(`${EXPECTED.date}`);
		expect(body).toContain(`${EXPECTED.start}〜${EXPECTED.end}`);
		// 「やったこと」はチャンネル名。件数は提出先の人には雑音なので出さない
		expect(body).toContain('・Slack #e2e-general');
		expect(body).not.toContain('5件');

		// ブラウザ向け（x-worklog-sync 無し）は本文を待たずに返し、後から script で届く
		const stream = new Client(app.origin);
		await stream.post('/auth/e2e', { secret: E2E_SECRET, email: 'free@example.com' });
		stream.sync = false;
		const streamed = await stream.get(`/nippou?date=${EXPECTED.date}`);
		expect(text(streamed.html)).toContain('記録を集めています');
		expect(streamed.html).toContain(`${EXPECTED.start}〜${EXPECTED.end}`);

		expect((await c.get('/nippou?date=2026-13-01')).status).toBe(400);
		expect((await c.get('/nippou?date=2099-01-01')).status).toBe(400);
	}, 30_000);

	it('ブラウザ向けは表を待たずに返し、集計は後から流れてくる', async () => {
		// 同じログイン状態で、集計を待たない既定の経路を見る
		const stream = new Client(app.origin);
		await stream.post('/auth/e2e', { secret: E2E_SECRET, email: 'free@example.com' });
		stream.sync = false;
		const res = await stream.get(`/reports/${targetMonth}`);
		expect(res.status).toBe(200);
		// ページ本体はスケルトンと見出しだけ
		expect(text(res.html)).toContain(`${targetMonth} の稼働表`);
		expect(text(res.html)).toContain('活動を集めています');
		expect(tableRows(res.html)).toHaveLength(0);
		// 集計はスケルトンより後ろ (ストリームの末尾) で届く。中身は同じ数字
		expect(res.html.indexOf('活動を集めています')).toBeLessThan(res.html.indexOf(EXPECTED.breakRange));
		expect(res.html).toContain(EXPECTED.start);
		expect(res.html).toContain(EXPECTED.breakRange);
	}, 30_000);

	it('集計が想定外に失敗しても、表の場所に出るだけで設定は触れる', async () => {
		const res = await c.get(`/reports/${targetMonth}?e2e_fail=${E2E_SECRET}`);
		expect(res.status).toBe(200);
		const body = text(res.html);
		expect(body).toContain(`${targetMonth} の稼働表`);
		expect(body).toContain('集計中にエラーが発生しました');
		expect(tableRows(res.html)).toHaveLength(0);
		// 集計と無関係な部分は残る（推定の調整・残業の内訳の設定）
		expect(body).toContain('推定の調整');
		expect(body).toContain('残業の内訳');
		// 例外のメッセージそのものは画面に出さない（トークン等が混ざりうる）
		expect(body).not.toContain('injected failure');

		// 鍵が合わなければ何も起きない（普通に集計される）
		const wrongKey = await c.get(`/reports/${targetMonth}?e2e_fail=nope`);
		expect(tableRows(wrongKey.html)).toHaveLength(1);
	}, 30_000);

	it('日報も同じ。失敗は本文の場所に出て、日付の移動は残る', async () => {
		const res = await c.get(`/nippou?date=${EXPECTED.date}&e2e_fail=${E2E_SECRET}`);
		expect(res.status).toBe(200);
		const body = text(res.html);
		expect(body).toContain('集計中にエラーが発生しました');
		expect(body).toContain('前日');
		expect(body).not.toContain('injected failure');
	}, 30_000);

	it('貼り付け用 TSV が正しい行に入っている', async () => {
		const res = await c.get(`/reports/${targetMonth}`);

		// data.tsv はハイドレーション用にページへ埋め込まれる。タブは \t として現れる。
		const row = `${EXPECTED.start}\\t${EXPECTED.end}\\t${EXPECTED.breakTotal}`;
		expect(res.html).toContain(row);
		// 活動が無い日は空の3列
		expect(res.html).toContain('\\t\\t');
	}, 30_000);

	it('提出用の Excel が用意される（指定テンプレートが無い人向け）', async () => {
		const res = await c.get(`/reports/${targetMonth}`);

		expect(text(res.html)).toContain('Excel をダウンロード');
		expect(text(res.html)).toContain('印刷 / PDF に保存');
		// ページに埋め込まれた base64 が zip (PK\x03\x04) で始まっている
		expect(res.html).toContain('UEsDB');
	}, 30_000);

	it('業務内容だけを1列で貼れる（時刻の列と離れている稼働表のため）', async () => {
		const res = await c.get(`/reports/${targetMonth}`);

		expect(text(res.html)).toContain('業務内容をコピー');
		// 箇条書きの1件。前後が空行（活動の無い日）なので、行の位置がそのまま日付になっている
		expect(res.html).toContain('\\n・Slack #e2e-general\\n');
		// 件数は付けない。提出先の人が読む欄なので投稿数は雑音になる
		expect(res.html).not.toContain('・Slack #e2e-general 5件');
	}, 30_000);

	it('推定パラメータを変えると数字が変わる', async () => {
		// 休憩閾値を3時間にすると昼休みが休憩とみなされず1セッションになる
		const res = await c.get(`/reports/${targetMonth}?break=180`);
		const rows = tableRows(res.html);

		expect(rows[0][3]).toBe('0:00'); // 休憩合計
		expect(rows[0][4]).toBe('4:08'); // 実働 = 9:26〜13:34 が丸ごと稼働になる
		expect(rows[0][7]).toBe(''); // 休憩時間帯も空
	}, 30_000);

	it('不正なタイムゾーンを渡しても 500 にならない', async () => {
		// Intl は不正な timeZone で RangeError を投げるので、既定へ落としていることを確認する
		const res = await c.get(`/reports/${targetMonth}?tz=garbage`);

		expect(res.status).toBe(200);
		expect(tableRows(res.html)[0][1]).toBe(EXPECTED.start); // JST 既定のまま
	}, 30_000);

	it('推定の既定値を保存・解除できる', async () => {
		const save = await c.post('/settings/defaults', {
			next: `/reports/${targetMonth}`,
			break: '180',
			perMsg: '30',
			tz: 'Asia/Tokyo'
		});
		expect(save.status).toBe(303);
		expect(save.location).toBe(`/reports/${targetMonth}?defaults=saved`);

		// クエリを付けずに生成すると保存した既定が使われる
		const saved = await c.get(`/reports/${targetMonth}`);
		expect(text(saved.html)).toContain('既定を保存済み');
		expect(tableRows(saved.html)[0][3]).toBe('0:00'); // 閾値180分なので昼休みが休憩にならない

		const reset = await c.post('/settings/defaults', {
			next: `/reports/${targetMonth}`,
			reset: '1'
		});
		expect(reset.location).toBe(`/reports/${targetMonth}?defaults=reset`);

		// 全体の既定（休憩60分）に戻る
		const back = await c.get(`/reports/${targetMonth}`);
		expect(text(back.html)).not.toContain('既定を保存済み');
		expect(tableRows(back.html)[0][3]).toBe(EXPECTED.breakTotal);
	}, 60_000);

	it('残業の内訳を出せる（所定を超えた分が法内残業になる）', async () => {
		// 15日が法定休日に当たると内訳が休日労働側に寄ってしまうので、必ず別の曜日にする
		const dow15 = new Date(`${EXPECTED.date}T00:00:00Z`).getUTCDay();

		const save = await c.post('/settings/work-rules', {
			next: `/reports/${targetMonth}`,
			enabled: '1',
			scheduled: '60',
			holidayDow: String((dow15 + 1) % 7),
			fixed: '0'
		});
		expect(save.status).toBe(303);
		expect(save.location).toBe(`/reports/${targetMonth}?rules=saved`);

		const res = await c.get(`/reports/${targetMonth}`);
		const body = text(res.html);
		expect(body).toContain('の残業の内訳');
		// 推定値に率を掛けさせない、という製品上の線なので文言も固定しておく
		expect(body).toContain('割増率や金額は計算しません');

		// 実働 2:15 のうち所定 1:00 を超えた 1:15 は、法定8時間の範囲内なので法内残業
		const row = tableRows(res.html);
		expect(row[0][7]).toBe('1:00'); // 所定内
		expect(row[0][8]).toBe('1:15'); // 法内残業
		expect(row[0][9]).toBe('0:00'); // 法定時間外

		const reset = await c.post('/settings/work-rules', {
			next: `/reports/${targetMonth}`,
			reset: '1'
		});
		expect(reset.location).toBe(`/reports/${targetMonth}?rules=reset`);

		// 既定に戻すと列も消える（必要ない人の表を太らせない）
		const back = await c.get(`/reports/${targetMonth}`);
		expect(tableRows(back.html)[0].length).toBe(9); // 8列 + 日報ボタン
		expect(text(back.html)).not.toContain('の残業の内訳');
	}, 60_000);

	it('保存時に不正な値を渡しても既定へ落ちる', async () => {
		await c.post('/settings/defaults', {
			next: `/reports/${targetMonth}`,
			break: '-5',
			perMsg: '99999',
			tz: 'garbage'
		});

		const res = await c.get(`/reports/${targetMonth}`);
		// 全体の既定（60 / 15 / Asia/Tokyo）に落ちているので通常の結果になる
		expect(tableRows(res.html)[0][1]).toBe(EXPECTED.start);
		expect(tableRows(res.html)[0][3]).toBe(EXPECTED.breakTotal);

		await c.post('/settings/defaults', { next: `/reports/${targetMonth}`, reset: '1' });
	}, 60_000);

	it('対象外の月は paywall になり、記録が残る', async () => {
		const locked = addMonths(targetMonth, -2);
		const res = await c.get(`/reports/${locked}`);

		expect(res.status).toBe(200);
		expect(text(res.html)).toContain(`${locked} は Pro の対象です`);
		expect(text(res.html)).toContain('管理者に Pro を付けてもらって');
		expect(res.html).not.toContain('/billing');

		const db = new Database(app.dbPath, { readonly: true });
		const hits = db
			.query('SELECT requested_month FROM paywall_hits')
			.all()
			.map((r) => (r as { requested_month: string }).requested_month);
		db.close();

		expect(hits).toContain(locked); // どれだけ遡りたいかの需要データ
	});

	it('未来の月は作れない', async () => {
		const future = addMonths(currentMonth(new Date(), 'Asia/Tokyo'), 1);
		expect((await c.get(`/reports/${future}`)).status).toBe(400);
	});

	it('不正な月の指定を弾く', async () => {
		expect((await c.get('/reports/2026-13')).status).toBe(400);
		expect((await c.get('/reports/nonsense')).status).toBe(400);
	});

	it('アカウント画面にもログアウトの経路がある（ヘッダーが使えない場合の保険）', async () => {
		const html = (await c.get('/account')).html;
		expect(html).toContain('action="/logout"');
	});

	it('ログアウトするとセッションが切れる', async () => {
		const out = await c.post('/logout');
		expect(out.status).toBe(303);

		const after = await c.get('/connect');
		expect(after.status).toBe(303);
		expect(after.location).toBe('/');
	});
});

describe('Pro ユーザー', () => {
	let c: Client;
	beforeAll(() => {
		c = new Client(app.origin);
	});

	it('過去の月も作れる', async () => {
		await c.post('/auth/e2e', { secret: E2E_SECRET, email: 'pro@example.com', plan: 'pro' });
		await c.post('/connect?/slack', { token: 'xoxp-e2e-token' });

		const old = addMonths(targetMonth, -6);
		const res = await c.get(`/reports/${old}`);

		expect(res.status).toBe(200);
		expect(text(res.html)).not.toContain('Pro の対象です');
		expect(text(res.html)).toContain(`${old} の稼働表`);
	}, 30_000);

	it('Pro は連携をいくつでも足せる', async () => {
		const res = await c.get('/connect');
		expect(text(res.html)).toContain('GitHub App をインストールする');
		expect(text(res.html)).not.toContain('繋げる連携は1つまで');
	});
});

describe('アカウント削除', () => {
	it('確認が一致しないと削除されず、一致すれば全データが消える', async () => {
		const c = new Client(app.origin);
		await c.post('/auth/e2e', { secret: E2E_SECRET, email: 'delete@example.com' });
		await c.post('/connect?/slack', { token: 'xoxp-e2e-token' });

		const wrong = await c.post('/account/delete', { confirm: 'wrong' });
		expect(wrong.location).toBe('/account?confirm_error=1');

		const db = new Database(app.dbPath, { readonly: true });
		const before = db
			.query("SELECT COUNT(*) AS c FROM users WHERE id IN (SELECT user_id FROM identities WHERE email = 'delete@example.com')")
			.get() as { c: number };
		db.close();
		expect(before.c).toBe(1);

		const ok = await c.post('/account/delete', { confirm: 'delete@example.com' });
		expect(ok.location).toBe('/?deleted=1');

		const db2 = new Database(app.dbPath, { readonly: true });
		const after = db2
			.query("SELECT COUNT(*) AS c FROM identities WHERE email = 'delete@example.com'")
			.get() as { c: number };
		const orphanCreds = db2
			.query('SELECT COUNT(*) AS c FROM source_credentials WHERE user_id NOT IN (SELECT id FROM users)')
			.get() as { c: number };
		db2.close();

		expect(after.c).toBe(0);
		expect(orphanCreds.c).toBe(0); // CASCADE が効いている
	}, 30_000);
});

describe('GitHub ログインの入口', () => {
	it('認可画面へ最小スコープでリダイレクトし、state を仕込む', async () => {
		const res = await new Client(app.origin).get('/auth/github');

		expect(res.status).toBe(302);
		const url = new URL(res.location!);
		expect(url.origin + url.pathname).toBe('https://github.com/login/oauth/authorize');
		expect(url.searchParams.get('scope')).toBe('read:user user:email');
		expect(url.searchParams.get('state')).toBeTruthy();
	});

	it('コールバックは code 無し・state 不一致を弾く', async () => {
		const c2 = new Client(app.origin);
		await c2.get('/auth/github'); // state クッキーを得る

		expect((await c2.get('/auth/github/callback')).status).toBe(400); // code が無い
		expect((await c2.get('/auth/github/callback?code=x&state=wrong')).status).toBe(400);
		expect((await c2.get('/auth/github/callback?error=access_denied')).status).toBe(400);
	});
});

describe('セッションの期限', () => {
	it('期限切れのセッションでは入れず、行が掃除される', async () => {
		const db = new Database(app.dbPath);
		const now = Math.floor(Date.now() / 1000);
		const userId = (
			db.query("SELECT user_id FROM identities WHERE email = 'free@example.com'").get() as {
				user_id: string;
			}
		).user_id;
		db.query('INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)').run(
			's_expired',
			userId,
			now - 60,
			now - 120
		);
		db.close();

		const expired = new Client(app.origin);
		// Cookie を直接載せるため fetch で叩く
		const res = await fetch(`${app.origin}/connect`, {
			headers: { Cookie: 'worklog_session=s_expired' },
			redirect: 'manual'
		});
		expect(res.status).toBe(303); // 未ログイン扱い
		void expired;

		const check = new Database(app.dbPath, { readonly: true });
		const row = check.query("SELECT 1 AS hit FROM sessions WHERE id = 's_expired'").get();
		check.close();
		expect(row).toBeNull(); // resolveSession が期限切れを削除している
	});
});

describe('ログイン前のサンプル', () => {
	it('繋ぐ前に成果物が見える', async () => {
		const body = text((await new Client(app.origin).get('/kadouhyou')).html);

		expect(body).toContain('こういうものが出ます');
		expect(body).toContain('サンプル（架空のデータ）');
		// 実物と同じ計算を通した数字が出ている
		expect(body).toContain('2026-06-01');
		expect(body).toContain('7:48');
		// 日をまたぐ日が 24 時以降の表記で出る
		expect(body).toContain('24:24');
		// 作業の材料も見せる（本文は出さない）
		expect(body).toContain('#dev-team');
		expect(body).toContain('メッセージの本文は取得しません');
	});
});

describe('対応ソースの表記', () => {
	it('規約・ポリシー・LP のサービス一覧が実装と揃っている', async () => {
		// Jira を足したときに規約とポリシーだけ古いまま残っていた。
		// 一覧を1箇所（#lib/sources）にまとめたので、ここで抜けを検出する。
		const c = new Client(app.origin);
		for (const path of ['/', '/nippou', '/kadouhyou', '/terms', '/privacy']) {
			const body = text((await c.get(path)).html);
			for (const label of SOURCE_LABELS) {
				expect(body).toContain(label);
			}
		}
	});
});

describe('キャッシュの扱い', () => {
	it('HTML はキャッシュさせない（ログアウト後に前の画面が戻らないように）', async () => {
		const c = new Client(app.origin);
		await c.post('/auth/e2e', { secret: E2E_SECRET, email: 'cache@example.com' });

		// ログイン済みのページこそ効かせたいので、セッションを持たせて取りに行く
		const session = c.cookie('worklog_session');
		expect(session).toBeTruthy();

		for (const path of ['/', '/account', '/connect']) {
			const res = await fetch(app.origin + path, {
				headers: { Accept: 'text/html', Cookie: `worklog_session=${session}` },
				redirect: 'manual'
			});
			expect(res.status).toBe(200);
			expect(res.headers.get('cache-control')).toBe('private, no-store');
		}

		// HTML 以外には付けない（ビルド成果物や静的ファイルのキャッシュを殺さないため）
		const asset = await fetch(`${app.origin}/favicon.svg`);
		expect(asset.status).toBe(200);
		expect(asset.headers.get('cache-control')).not.toBe('private, no-store');
	});
});

describe('ヘッダーのログアウト', () => {
	it('ボタンが li の直下にあり、フォームに紐づいている', async () => {
		// li > form > button にすると当たり判定が form 側に付き、
		// ホバーの色は出るのにクリックが button へ届かない（押しても何も起きない）。
		const c = new Client(app.origin);
		await c.post('/auth/e2e', { secret: E2E_SECRET, email: 'logoutui@example.com' });
		const html = (await c.get('/')).html;

		// ボタンは li の直下（他の項目と同じ形）で、フォームとは form 属性で紐づく
		// li の属性は問わない（Svelte の scoped class が付く）。見るのは入れ子の形だけ
		expect(html).toMatch(/<li[^>]*>\s*<button[^>]*form="logout-form"[^>]*>\s*ログアウト/);
		expect(html).toMatch(/<form[^>]*id="logout-form"[^>]*>/);
		expect(html).toMatch(/id="logout-form"[^>]*action="\/logout"|action="\/logout"[^>]*id="logout-form"/);
		// メニューの中にフォームを入れない（当たり判定が form 側に付いてしまう）
		expect(html).not.toMatch(/<li[^>]*>\s*<form/);
	});
});

describe('CSP', () => {
	it('外部は塞いだままにする', async () => {
		const res = await fetch(`${app.origin}/`, { redirect: 'manual' });
		const csp = res.headers.get('content-security-policy') ?? '';

		expect(csp).not.toContain('cloudflareinsights');
		expect(csp).not.toContain('stripe');
		expect(csp).toContain("form-action 'self'");
		expect(csp).toContain("default-src 'self'");
		expect(csp).toContain("object-src 'none'");
		expect(csp).toContain("frame-ancestors 'none'");
		// 画像やスタイルまでは開けない
		expect(csp).toContain("img-src 'self' data:");
	});
});

describe('日報の入口', () => {
	it('/nippou から来た人はログイン後も日報の画面に戻る', async () => {
		const n = new Client(app.origin);
		const landing = await n.get('/nippou');
		expect(landing.status).toBe(200);
		expect(text(landing.html)).toContain('日報、書かずに作れます');
		expect(n.cookie('worklog_intent')).toBe('nippou');

		const login = await n.post('/auth/e2e', { secret: E2E_SECRET, email: 'nippou@example.com' });
		expect(login.location).toBe('/nippou');

		// 繋ぐ前は接続への案内。稼働表の画面には流さない
		const page = await n.get('/nippou');
		expect(page.status).toBe(200);
		expect(text(page.html)).toContain('まずサービスを1つ接続してください');
	});

	it('繋ぐ前の画面にも見本が残る（LP で見たものを消してから頼まない）', async () => {
		const n = new Client(app.origin);
		const landing = await n.get('/nippou');
		const sample = text(landing.html);
		// LP の見本の中身。日付は毎回変わるので、形の部分だけを見る
		expect(sample).toContain('■ 稼働');
		expect(sample).toContain('■ やったこと');

		await n.post('/auth/e2e', { secret: E2E_SECRET, email: 'sample@example.com' });

		const page = await n.get('/nippou');
		const after = text(page.html);
		expect(after).toContain('まずサービスを1つ接続してください');
		expect(after).toContain('繋ぐとこれが出ます');
		expect(after).toContain('■ 稼働');
		expect(after).toContain('■ やったこと');
		expect(after).toContain('■ 明日やること');
	});

	it('稼働表の LP に来ると意図が上書きされ、ログイン済みなら稼働表の画面へ', async () => {
		const n = new Client(app.origin);
		await n.get('/nippou');
		const lp = await n.get('/kadouhyou');
		expect(lp.status).toBe(200);
		expect(text(lp.html)).toContain('先月の稼働表、今から作れます');
		expect(n.cookie('worklog_intent')).toBe('kadouhyou');

		const login = await n.post('/auth/e2e', { secret: E2E_SECRET, email: 'kadouhyou@example.com' });
		expect(login.location).toBe('/');
		expect((await n.get('/kadouhyou')).location).toBe('/');
	});

	it('トップから入った人は今までどおりトップに戻る', async () => {
		const n = new Client(app.origin);
		const login = await n.post('/auth/e2e', { secret: E2E_SECRET, email: 'plain@example.com' });
		expect(login.location).toBe('/');
	});
});
