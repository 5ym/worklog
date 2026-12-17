import type { SourceKind } from './worklog/entitlement';

/**
 * 対応ソースの一覧。**server 側に置かない。**
 *
 * 利用規約・プライバシーポリシー・LP でも「どのサービスに繋ぐか」を列挙する必要があり、
 * 別々に書いていたら Jira を足したときに規約とポリシーだけ古いままになった。
 * 一覧はここ1箇所だけにして、画面はここから並べる。
 */
export interface SourceInfo {
	kind: SourceKind;
	label: string;
	description: string;
}

/**
 * 対応ソースの一覧。順序はそのまま画面の並び順になる。
 *
 * 以前は Slack だけを「主ソース」として別格に置いていたが、やめた。
 * ソースが増え、GitHub App のように数クリックで繋がるものも出てきた今、
 * 「まず Slack を繋げ」という案内は Slack を使っていない現場の人を弾くだけになる。
 * どれが効くかは働き方次第なので、並列に見せて本人に選んでもらう。
 */
export const SOURCES: SourceInfo[] = [
	{
		kind: 'slack',
		label: 'Slack',
		description: '自分の投稿時刻。チャットが主な作業記録なら、これだけで稼働表が成立する。'
	},
	{
		kind: 'github',
		label: 'GitHub',
		description: 'コミット時刻。App を入れるだけで繋がる。'
	},
	{
		kind: 'gitlab',
		label: 'GitLab',
		description: '本人の活動イベント（プッシュ・コメント・MR など）。自ホストにも対応。'
	},
	{
		kind: 'backlog',
		label: 'Backlog',
		description: '課題コメント・更新などの行動履歴。'
	},
	{
		kind: 'jira',
		label: 'Jira',
		description: '課題の変更履歴（ステータス変更・項目の編集など）。'
	},
	{
		kind: 'openproject',
		label: 'OpenProject',
		description: 'work package のコメント・更新。'
	},
	{
		kind: 'redmine',
		label: 'Redmine',
		description: 'チケットの更新履歴。自ホストにも対応。'
	},
	{
		kind: 'plane',
		label: 'Plane',
		description: '作業項目の更新・状態の変化・コメント・作業時間の記録。自ホストにも対応。'
	},
	{
		kind: 'google',
		label: 'Google ドライブ',
		description:
			'ドキュメントやスプレッドシートを編集した時刻。資料を書く時間は他のソースに出ないので、そこを埋める。'
	}
];

/** 規約やポリシーで列挙するときの表記。 */
export const SOURCE_LABELS = SOURCES.map((s) => s.label);
