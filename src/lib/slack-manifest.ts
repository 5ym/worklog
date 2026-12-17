/**
 * ユーザーが自分のワークスペースに「内部アプリ」を作るための App Manifest。
 *
 * Slack Marketplace はガイドラインで search:read を拒否スコープに名指ししているため、
 * 配布アプリとしては成立しない。代わりにユーザー自身が内部アプリを作る形を取る。
 * 内部アプリなら search:read は現役で、2025年5月のレート制限強化の対象外でもある。
 *
 * Manifest を URL に載せて渡すことで、ユーザー側の手数を
 *   リンクを踏む → Create → Install to Workspace → Allow → xoxp- をコピー
 * まで縮められる。要求するのは search:read ひとつだけなので同意画面も軽い。
 *
 * **bot スコープを1つも持たないので、Slack の「Create and Install」が
 * 「Installation was not completed」と表示する。** アプリの作成自体は成功していて、
 * 一覧を再読み込みすれば出てくる（連携画面の手順にその旨を書いてある）。
 * bot スコープを足せば消えると思われるが、やらない。要求権限が増えて同意画面が重くなり、
 * 管理者承認が要る確率も上がる。「search:read ひとつだけ」はこの製品の説明のしやすさ
 * そのものなので、ポップアップの見た目のために崩す価値がない。
 */

export const SLACK_APP_MANIFEST_YAML = `display_information:
  name: worklog
  description: 自分の投稿履歴から稼働表の下書きを作ります
  background_color: "#1f2937"
oauth_config:
  scopes:
    user:
      - search:read
settings:
  org_deploy_enabled: false
  socket_mode_enabled: false
  token_rotation_enabled: false
`;

export function slackAppCreateUrl(): string {
	return `https://api.slack.com/apps?new_app=1&manifest_yaml=${encodeURIComponent(
		SLACK_APP_MANIFEST_YAML
	)}`;
}
