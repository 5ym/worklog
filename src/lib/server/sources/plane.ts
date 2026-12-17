import { normalizePlaneInput, splitList } from '#lib/worklog/normalize.js';
import { forEachConnection, listCredentialMeta, saveCredential } from '../credentials';
import { SourceError } from '../http';
import type { DateRange } from '#lib/worklog/dates.js';
import {
	DEADLINE_MS,
	fetchPlaneConnections,
	PlaneClient,
	workspacePath,
	type PlaneConn,
	type PlaneFetch,
	type PlaneMeta
} from './plane-fetch';

export type { PlaneMeta, PlaneFetch } from './plane-fetch';

/**
 * Plane（自ホスト・Cloud のどちらも）の活動を取り込む。
 *
 * 認証は本人の Personal Access Token（プロフィール設定 → Personal Access Tokens）を
 * `X-API-Key` ヘッダで送る。個人に紐づくので管理者の承認は要らない。
 *
 * Jira / Redmine / OpenProject と同じく、ユーザー横断の活動一覧 API が無いので2段階で取る。
 *   1. 各プロジェクトの作業項目を更新が新しい順に読み、自分が作成者 / 担当者のものを集める
 *   2. 各作業項目の活動（状態の変化・項目の編集）・コメント・作業時間の記録から自分の分だけ抜く
 * 他人の作業項目へのコメントは対象外になる（Jira と同じ制約）。
 *
 * **本文は受け取らない。** 一覧もコメントも `fields` で「誰が・いつ」だけに絞って頼む。
 *
 * **レート制限が厳しい（API キーごとに毎分60回）。** 取得の中身（使い回し・待ち・時間切れ）は
 * plane-fetch.ts。ここは接続の保存と DB からの読み出しだけ。
 */

export interface PlaneInput {
	url: string;
	workspace: string;
	apiKey: string;
	projects: string;
}

export async function connectPlane(userId: string, input: PlaneInput): Promise<PlaneMeta> {
	const { baseUrl, workspace } = normalizePlaneInput(input.url, input.workspace);
	const apiKey = input.apiKey.trim();
	if (!baseUrl) throw new SourceError('plane', 'インスタンスの URL を入力してください。');
	if (!workspace) throw new SourceError('plane', 'ワークスペースの slug を入力してください。');
	if (!apiKey) throw new SourceError('plane', 'API キーを入力してください。');

	const client = new PlaneClient(baseUrl, apiKey);
	// 疎通確認だけ。本人の ID は保存せず、生成のたびに取り直す。
	await client.me();
	// ワークスペースの slug の誤りはここで分かる。キーは通っているので、403 も「そのワークスペースに入れない」
	const r = await client.get(`${workspacePath(workspace)}/projects/?per_page=1`, [403, 404]);
	if (typeof r === 'object' && r !== null && 'missing' in r) {
		throw new SourceError(
			'plane',
			`ワークスペース「${workspace}」が見つからないか、参加していません。slug を確認してください。`
		);
	}

	const meta: PlaneMeta = { baseUrl, workspace, projects: splitList(input.projects) };
	// インスタンスとワークスペースの組で同一性を見る
	saveCredential(userId, 'plane', `${baseUrl}/${workspace}`, apiKey, meta);
	return meta;
}

export function listPlaneConnections(userId: string) {
	return listCredentialMeta<PlaneMeta>(userId, 'plane');
}

/**
 * 稼働表の生成から呼ぶ。`deadlineMs` を過ぎたら取れた分だけを返し、残りは裏で取り続ける。
 */
export async function fetchPlaneTimestamps(
	userId: string,
	range: DateRange,
	allowed?: Set<string>,
	deadlineMs = DEADLINE_MS
): Promise<PlaneFetch> {
	const conns = await forEachConnection<PlaneMeta, PlaneConn>(
		userId,
		'plane',
		async (cred) => cred,
		allowed
	);
	return fetchPlaneConnections(conns, range, deadlineMs);
}
