/**
 * 運営者の情報。利用規約・プライバシーポリシー（どちらも雛形）に差し込む。
 * 自分のサーバーを人に使わせるなら、ここと両ページの本文を自分の運用に合わせて書き換えること。
 *
 * 空のままだと両ページに「未記入」の警告が出る。
 */
export const OPERATOR = {
	/** 運営者名（個人名・屋号・法人名） */
	name: '',
	/** 問い合わせ先メールアドレス */
	email: '',
	/** サービス名 */
	serviceName: 'worklog',
	/** 規約・ポリシーの最終改定日 (YYYY-MM-DD) */
	updatedAt: ''
} as const;

export const REQUIRED_OPERATOR_FIELDS = ['name', 'email'] as const;

/** 未記入の必須項目 */
export function missingOperatorFields(): string[] {
	const labels: Record<string, string> = {
		name: '運営者名',
		email: '問い合わせ先メールアドレス'
	};
	return REQUIRED_OPERATOR_FIELDS.filter((k) => !OPERATOR[k]).map((k) => labels[k]);
}

export const isLegalConfigured = () => missingOperatorFields().length === 0;

/** 未記入なら分かる形で表示する（空欄で公開されるより目立つほうがよい） */
export const field = (value: string) => value || '（未記入）';
