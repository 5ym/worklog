import { createSign } from 'node:crypto';
import * as env from '$app/env/private';
import { SourceError } from './http';

/**
 * 稼働ソースとしての GitHub 連携に使う GitHub App。
 *
 * ログイン用の OAuth App とは別物。ログインでは read:user と user:email しか
 * 要求しない方針（docs/decisions/0003）を守りつつ、リポジトリの読み取りだけを
 * 本人がインストール時に選べるようにするための分離。
 *
 * PAT 方式をやめた理由: 発行手順（スコープ選択・期限設定・コピペ）が重く、
 * classic PAT はアカウント全体に効いてしまう。App なら本人がリポジトリ単位で選べる。
 */

export function githubAppConfig(): { appId: string; slug: string; privateKey: string } {
	const appId = env.GITHUB_APP_ID?.trim();
	const slug = env.GITHUB_APP_SLUG?.trim();
	const privateKey = env.GITHUB_APP_PRIVATE_KEY?.trim();
	if (!appId || !slug || !privateKey) {
		throw new SourceError(
			'github',
			'GitHub App が未設定です（GITHUB_APP_ID / GITHUB_APP_SLUG / GITHUB_APP_PRIVATE_KEY）。'
		);
	}
	return { appId, slug, privateKey: privateKey.replace(/\\n/g, '\n') };
}

export const isGithubAppConfigured = () =>
	Boolean(env.GITHUB_APP_ID && env.GITHUB_APP_SLUG && env.GITHUB_APP_PRIVATE_KEY);

export function installUrl(state: string): string {
	const { slug } = githubAppConfig();
	return `https://github.com/apps/${slug}/installations/new?state=${encodeURIComponent(state)}`;
}

const b64url = (input: string | Buffer) =>
	Buffer.from(input).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/**
 * App を名乗るための JWT（RS256）。ライブラリを足さず node:crypto で署名する。
 * 有効期限は短く取る（GitHub の上限は10分）。
 */
function appJwt(): string {
	const { appId, privateKey } = githubAppConfig();
	const now = Math.floor(Date.now() / 1000);
	const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
	const payload = b64url(JSON.stringify({ iat: now - 60, exp: now + 540, iss: appId }));

	const signer = createSign('RSA-SHA256');
	signer.update(`${header}.${payload}`);
	const signature = b64url(signer.sign(privateKey));

	return `${header}.${payload}.${signature}`;
}

/** インストールに紐づく短命トークン（約1時間）。保存せず都度発行する。 */
export async function installationToken(apiBase: string, installationId: string): Promise<string> {
	const res = await fetch(`${apiBase}/app/installations/${installationId}/access_tokens`, {
		method: 'POST',
		headers: {
			Authorization: `Bearer ${appJwt()}`,
			Accept: 'application/vnd.github+json',
			'User-Agent': 'worklog',
			'X-GitHub-Api-Version': '2022-11-28'
		}
	});

	if (res.status === 404) {
		throw new SourceError(
			'github',
			'GitHub App のインストールが見つかりません。連携し直してください（アンインストールされた可能性があります）。'
		);
	}
	if (!res.ok) {
		throw new SourceError('github', `GitHub App のトークンを取得できませんでした (HTTP ${res.status})。`);
	}

	const json = (await res.json()) as { token?: string };
	if (!json.token) throw new SourceError('github', 'GitHub App のトークンが空でした。');
	return json.token;
}
