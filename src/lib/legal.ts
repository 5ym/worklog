/**
 * 事業者情報。自分で公開・運営するときはここを埋めること（このリポジトリでは空にしてある）。
 *
 * 空のままだと利用規約・プライバシーポリシー・特定商取引法表記の各ページに
 * 「未記入」の警告が出る。有料で販売する以上、ここを空で公開してはいけない。
 */
export const OPERATOR = {
	/** 事業者名（屋号または法人名） */
	name: '',
	/** 運営責任者名 */
	representative: '',
	/** 所在地（個人事業なら「請求があり次第、遅滞なく開示します」でもよい） */
	address: '',
	/** 問い合わせ先メールアドレス */
	email: '',
	/** 電話番号（請求があった場合に遅滞なく開示する運用なら「請求があり次第開示」でも可） */
	phone: '',
	/** サービス名 */
	serviceName: 'worklog',
	/** 規約・ポリシーの最終改定日 (YYYY-MM-DD) */
	updatedAt: ''
} as const;

export const REQUIRED_OPERATOR_FIELDS = ['name', 'representative', 'address', 'email'] as const;

/** 未記入の必須項目 */
export function missingOperatorFields(): string[] {
	const labels: Record<string, string> = {
		name: '事業者名',
		representative: '運営責任者名',
		address: '所在地',
		email: '問い合わせ先メールアドレス'
	};
	return REQUIRED_OPERATOR_FIELDS.filter((k) => !OPERATOR[k]).map((k) => labels[k]);
}

export const isLegalConfigured = () => missingOperatorFields().length === 0;

/** 未記入なら分かる形で表示する（空欄で公開されるより目立つほうがよい） */
export const field = (value: string) => value || '（未記入）';
