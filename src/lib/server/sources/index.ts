import type { SourceKind } from '../credentials';
import { listSlackConnections } from './slack';
import { listGithubConnections } from './github';
import { listGitlabConnections } from './gitlab';
import { listBacklogConnections } from './backlog';
import { listJiraConnections } from './jira';
import { listOpenProjectConnections } from './openproject';
import { listRedmineConnections } from './redmine';
import { listGoogleConnections } from './google';
import { listPlaneConnections } from './plane';

export { connectSlack, fetchSlackTimestamps, listSlackConnections } from './slack';
export {
	connectGithubInstallation,
	fetchGithubTimestamps,
	listGithubConnections
} from './github';
export { connectGitlab, fetchGitlabTimestamps, listGitlabConnections } from './gitlab';
export { connectRedmine, fetchRedmineTimestamps, listRedmineConnections } from './redmine';
export { connectBacklog, fetchBacklogTimestamps, listBacklogConnections } from './backlog';
export {
	connectJira,
	connectJiraOAuth,
	fetchJiraTimestamps,
	listJiraConnections
} from './jira';
export {
	connectOpenProject,
	fetchOpenProjectTimestamps,
	listOpenProjectConnections
} from './openproject';
export { connectGoogle, fetchGoogleTimestamps, listGoogleConnections } from './google';
export { connectPlane, fetchPlaneTimestamps, listPlaneConnections } from './plane';

export { SOURCES, SOURCE_LABELS, type SourceInfo } from '#lib/sources.js';

/**
 * 画面表示用の接続一覧。
 *
 * ソースごとに meta の形が違うので、ここで「見出し」と「補足」の2つの文字列に潰す。
 * こうしておくと画面側がソース別の分岐を持たずに済み、接続が複数あっても同じ形で並べられる。
 */
export interface ConnectionInfo {
	id: string;
	/** 上限を超えた分を落とす判定に使う（古い接続から残す） */
	createdAt: number;
	/** 接続先の見出し（ワークスペース名・インストール先・スペース・URL） */
	detail: string;
	/** 補足（本人のユーザー名など）。無ければ空。 */
	sub: string;
	updatedAt: number;
}

export type ConnectionSummary = Record<SourceKind, ConnectionInfo[]>;

export function connectionSummary(userId: string): ConnectionSummary {
	return {
		slack: listSlackConnections(userId).map((c) => ({
			id: c.id,
			createdAt: c.createdAt,
			detail: c.meta.teamName,
			sub: c.meta.slackUserId,
			updatedAt: c.updatedAt
		})),
		github: listGithubConnections(userId).map((c) => ({
			id: c.id,
			createdAt: c.createdAt,
			detail: c.meta.account || c.meta.login,
			sub:
				c.meta.repositorySelection === 'all'
					? 'すべてのリポジトリ'
					: `選択した ${c.meta.repoCount} 件`,
			updatedAt: c.updatedAt
		})),
		gitlab: listGitlabConnections(userId).map((c) => ({
			id: c.id,
			createdAt: c.createdAt,
			detail: c.meta.baseUrl,
			sub: c.meta.username,
			updatedAt: c.updatedAt
		})),
		backlog: listBacklogConnections(userId).map((c) => ({
			id: c.id,
			createdAt: c.createdAt,
			detail: c.meta.space,
			sub: c.meta.userName,
			updatedAt: c.updatedAt
		})),
		jira: listJiraConnections(userId).map((c) => ({
			id: c.id,
			createdAt: c.createdAt,
			detail: c.meta.baseUrl,
			sub: [c.meta.siteName, c.meta.projects.join(', ')].filter(Boolean).join(' / '),
			updatedAt: c.updatedAt
		})),
		openproject: listOpenProjectConnections(userId).map((c) => ({
			id: c.id,
			createdAt: c.createdAt,
			detail: c.meta.baseUrl,
			sub: [c.meta.userName, c.meta.projects.join(', ')].filter(Boolean).join(' / '),
			updatedAt: c.updatedAt
		})),
		redmine: listRedmineConnections(userId).map((c) => ({
			id: c.id,
			createdAt: c.createdAt,
			detail: c.meta.baseUrl,
			sub: [c.meta.userName, c.meta.projects.join(', ')].filter(Boolean).join(' / '),
			updatedAt: c.updatedAt
		})),
		plane: listPlaneConnections(userId).map((c) => ({
			id: c.id,
			createdAt: c.createdAt,
			detail: `${c.meta.baseUrl}/${c.meta.workspace}`,
			sub: c.meta.projects.join(', '),
			updatedAt: c.updatedAt
		})),
		google: listGoogleConnections(userId).map((c) => ({
			id: c.id,
			createdAt: c.createdAt,
			detail: c.meta.email || 'Google アカウント',
			sub: '',
			updatedAt: c.updatedAt
		}))
	};
}

/** 1つでも接続があるか。 */
export const hasAnyConnection = (s: ConnectionSummary): boolean =>
	Object.values(s).some((list) => list.length > 0);
