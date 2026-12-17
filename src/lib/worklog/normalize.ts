/**
 * ユーザー入力の正規化。純粋関数なのでここに置く（server 側は再輸出するだけ）。
 * 「example と打っても example.backlog.com にする」のような気の利かせ方は、
 * 壊れても静かに間違った URL を叩くだけなので、テストで固定しておく価値が高い。
 */

/** "example" / "example.backlog.com" / "https://example.backlog.jp/" のいずれでも受け付け、ホスト名に正規化する。 */
export function normalizeBacklogSpace(raw: string): string {
	const space = raw
		.trim()
		.replace(/^https?:\/\//, '')
		.replace(/\/+$/, '');
	if (!space) return '';
	return space.includes('.') ? space : `${space}.backlog.com`;
}

/** 末尾スラッシュを除去し、スキーム省略時は https:// を補う。自ホストのインスタンス URL 全般に使う。 */
export function normalizeBaseUrl(raw: string): string {
	const trimmed = raw.trim().replace(/\/+$/, '');
	if (!trimmed) return '';
	return /^https?:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`;
}

/** カンマ区切りの入力を配列にする。空要素は落とす。 */
export function splitList(raw: string): string[] {
	return raw
		.split(',')
		.map((s) => s.trim())
		.filter(Boolean);
}

/** Plane の画面側のパスで、ワークスペースの slug ではない先頭セグメント。 */
const PLANE_NON_WORKSPACE_PATHS = new Set(['api', 'god-mode', 'profile', 'accounts', 'invitations']);

/**
 * Plane のインスタンス URL とワークスペースの slug を正規化する。
 *
 * 画面の URL（`https://plane.example.com/my-team/projects/...`）をそのまま貼る人が多いので、
 * slug が空ならパスの先頭から拾う。API を叩くのはオリジン直下の `/api/v1/` なので、
 * ベース URL はオリジンだけにする（`/api/v1` まで貼られても二重にならない）。
 *
 * Plane Cloud は画面が app.plane.so、API が api.plane.so と別ホストなので付け替える。
 */
export function normalizePlaneInput(
	rawUrl: string,
	rawWorkspace: string
): { baseUrl: string; workspace: string } {
	const base = normalizeBaseUrl(rawUrl);
	let workspace = rawWorkspace.trim().replace(/^\/+|\/+$/g, '').toLowerCase();
	if (!base) return { baseUrl: '', workspace };

	let url: URL;
	try {
		url = new URL(base);
	} catch {
		return { baseUrl: '', workspace };
	}

	const first = url.pathname.split('/').filter(Boolean)[0];
	if (!workspace && first && !PLANE_NON_WORKSPACE_PATHS.has(first)) {
		// 壊れたパーセントエンコード（%zz）で例外にしない。そのまま使えば slug の誤りとして画面に出る
		let segment = first;
		try {
			segment = decodeURIComponent(first);
		} catch {
			// 生の値のまま
		}
		workspace = segment.toLowerCase();
	}
	if (url.hostname === 'app.plane.so') url.hostname = 'api.plane.so';

	return { baseUrl: url.origin, workspace };
}
