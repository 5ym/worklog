/**
 * ユーザーのプランを直接書き換える運用スクリプト。
 *
 * 用途:
 *   - ローカルで Pro の画面を確認したいとき（paywall は他のユーザーに対して効いたまま）
 *   - 初期ユーザーや自分のアカウントを無償で Pro にしたいとき
 *
 * HTTP のエンドポイントにしていないのは、本番に開く口を作らないため。
 * 本番で使う場合はコンテナの中で実行する:
 *   docker compose exec worklog bun scripts/set-plan.ts me@example.com pro
 *
 * 使い方:
 *   bun scripts/set-plan.ts                      一覧
 *   bun scripts/set-plan.ts <email> pro|free     変更
 *
 * 注意: Stripe とは同期しない。ここで pro にしたアカウントは Stripe の
 * サブスクリプションを持たないので、請求ポータルは開けない（画面側で出さないようにしてある）。
 * 逆に、実際に課金しているユーザーをここで free にしても、webhook が来れば pro に戻る。
 */
import { Database } from 'bun:sqlite';

const DATABASE_PATH = process.env.DATABASE_PATH || './data/worklog.db';
const [email, plan] = process.argv.slice(2);

const db = new Database(DATABASE_PATH);

interface UserRow {
	id: string;
	email: string | null;
	plan: string;
	subscription_status: string | null;
	stripe_customer_id: string | null;
}

const users = () =>
	db
		.query(
			`SELECT u.id, i.email, u.plan, u.subscription_status, u.stripe_customer_id
			 FROM users u
			 LEFT JOIN identities i ON i.user_id = u.id
			 ORDER BY i.email`
		)
		.all() as UserRow[];

if (!email) {
	const rows = users();
	if (rows.length === 0) {
		console.log('ユーザーがいません。');
	} else {
		console.log(`${DATABASE_PATH}\n`);
		for (const u of rows) {
			const stripe = u.stripe_customer_id ? ` stripe=${u.subscription_status ?? '?'}` : '';
			console.log(`  ${(u.email ?? '(メールなし)').padEnd(32)} ${u.plan}${stripe}`);
		}
	}
	console.log('\n変更: bun scripts/set-plan.ts <email> pro|free');
	process.exit(0);
}

if (plan !== 'pro' && plan !== 'free') {
	console.error(`プランは pro か free を指定してください: ${plan ?? '(未指定)'}`);
	process.exit(1);
}

const target = db
	.query('SELECT user_id FROM identities WHERE email = ? LIMIT 1')
	.get(email) as { user_id: string } | null;

if (!target) {
	console.error(`該当するユーザーがいません: ${email}`);
	console.error('一覧: bun scripts/set-plan.ts');
	process.exit(1);
}

db.query('UPDATE users SET plan = ?, plan_updated_at = ? WHERE id = ?').run(
	plan,
	Math.floor(Date.now() / 1000),
	target.user_id
);

console.log(`${email} を ${plan} にしました。`);
