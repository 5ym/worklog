/**
 * 同時実行数を決めて配列を処理する。
 *
 * 稼働ソースの取得は「一覧を引いてから、1件ずつ詳細を引く」形が多い
 * （課題の変更履歴、work package の活動、リポジトリのコミット）。
 * ここを直列で回すと、件数×往復時間がそのまま生成時間になる。
 *
 * **バッチ分割ではなく手が空いた順に次を取る。** N件ずつ区切って
 * Promise.all で待つ書き方だと、区切りごとに一番遅い1件を全員で待つことになり、
 * 応答時間にばらつきのある API では効きが悪い。
 */
export async function mapLimit<T, R>(
	items: T[],
	limit: number,
	fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
	if (items.length === 0) return [];

	const results = new Array<R>(items.length);
	let next = 0;

	const worker = async () => {
		for (;;) {
			const i = next++;
			if (i >= items.length) return;
			results[i] = await fn(items[i], i);
		}
	};

	await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
	return results;
}
