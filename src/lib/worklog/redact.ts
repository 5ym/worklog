/**
 * 外部（エラー通知など）へ出す文字列から、資格情報らしき値を伏せる。
 *
 * **$env を import しないこと。**ここを純粋に保っているのでユニットテストから直接呼べる。
 * 通知に秘密が混ざるのは、通知が無いことより悪いので、ここは必ずテストで縛る。
 *
 * 特に Backlog は API キーを URL のクエリに載せるので、fetch の失敗メッセージに
 * そのまま出てくる。
 */
export function redact(input: string): string {
	return (
		input
			// URL のクエリに乗る資格情報（Backlog の apiKey など）
			.replace(/([?&](?:apiKey|api_key|token|key|secret|access_token)=)[^&\s"']+/gi, '$1***')
			// Authorization ヘッダの中身
			.replace(/(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/g, '$1 ***')
			// 各サービスのトークンの見た目
			.replace(/xox[baprs]-[A-Za-z0-9-]+/g, 'xox***')
			.replace(/gh[pousr]_[A-Za-z0-9]+/g, 'gh***')
			.replace(/glpat-[A-Za-z0-9_-]+/g, 'glpat-***')
			.replace(/sk_(live|test)_[A-Za-z0-9]+/g, 'sk_$1_***')
			.replace(/whsec_[A-Za-z0-9]+/g, 'whsec_***')
			.replace(/ATATT[A-Za-z0-9._=-]+/g, 'ATATT***')
			// PEM（GitHub App の秘密鍵）は行ごと落とす
			.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '***')
	);
}

/** 長すぎる本文を切る。通知は読める量に収める。 */
export const shorten = (s: string, max = 900): string =>
	s.length > max ? `${s.slice(0, max)}…` : s;

/**
 * メールアドレスを伏せる。
 *
 * 通知は本人以外も読むチャンネルに流れるので、そのまま載せない。
 * 誰から来たかは分かる程度に残す（同じ人からの通知を追えるだけの情報は要る）。
 * 実際に連絡するときは管理画面で引く。
 */
export function maskEmail(email: string | null | undefined): string {
	if (!email) return '(なし)';
	const at = email.lastIndexOf('@');
	if (at <= 0) return '***';
	const local = email.slice(0, at);
	const head = local.slice(0, Math.min(2, local.length - 1)) || local.slice(0, 1);
	return `${head}***${email.slice(at)}`;
}
