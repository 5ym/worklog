/**
 * ユーザーのプランを直接書き換える運用コマンド。終了コードを返す。
 *
 * 用途:
 *   - ENFORCE_PLAN_LIMITS=true で Pro の画面を確認したいとき
 *   - ENFORCE_PLAN_LIMITS=true で運用していて、特定の人に全期間・連携無制限を開けたいとき
 *
 * HTTP のエンドポイントにしていないのは、本番に開く口を作らないため。
 * 配信用のイメージには bun が無いので、サーバーの実行ファイルに引数で渡す (hooks.server.ts):
 *   docker exec worklog worklog set-plan                      一覧
 *   docker exec worklog worklog set-plan <email> pro|free     変更
 * 開発中は ./s.sh p (scripts/set-plan.ts)。
 *
 * プランが効くのは ENFORCE_PLAN_LIMITS=true のときだけ（既定は制限なしで、全員が全期間・全ソースを使える）。
 * $env に依存させない (bun で直に動かすため)。
 */
import { Database } from 'bun:sqlite';

export function setPlan([email, plan]: string[]): number {
	const path = process.env.DATABASE_PATH || './data/worklog.db';
	const db = new Database(path);

	if (!email) {
		const rows = db
			.query(
				`SELECT i.email, u.plan
				 FROM users u
				 LEFT JOIN identities i ON i.user_id = u.id
				 ORDER BY i.email`
			)
			.all() as { email: string | null; plan: string }[];
		if (rows.length === 0) {
			console.log('ユーザーがいません。');
		} else {
			console.log(`${path}\n`);
			for (const u of rows) console.log(`  ${(u.email ?? '(メールなし)').padEnd(32)} ${u.plan}`);
		}
		console.log('\n変更: set-plan <email> pro|free');
		return 0;
	}

	if (plan !== 'pro' && plan !== 'free') {
		console.error(`プランは pro か free を指定してください: ${plan ?? '(未指定)'}`);
		return 1;
	}

	const target = db
		.query('SELECT user_id FROM identities WHERE email = ? LIMIT 1')
		.get(email) as { user_id: string } | null;
	if (!target) {
		console.error(`該当するユーザーがいません: ${email}`);
		console.error('一覧: set-plan');
		return 1;
	}

	db.query('UPDATE users SET plan = ?, plan_updated_at = ? WHERE id = ?').run(
		plan,
		Math.floor(Date.now() / 1000),
		target.user_id
	);
	console.log(`${email} を ${plan} にしました。`);
	return 0;
}
