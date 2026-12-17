import * as env from '$app/env/private';
import { SourceError } from './http';

/**
 * Google の OAuth 2.0。Google ドライブの活動時刻を取るために使う。
 *
 * **審査を通していない（テストモードで運用している）。**
 *
 * ドライブ系のスコープは Google の「制限付きスコープ」で、本番公開するには
 * 第三者機関による年次のセキュリティ評価（CASA）が要る。年額の固定費が乗るので、
 * 有料の利用者がいない段階では割に合わない。テストモードなら審査なしで使えるが、
 * 代わりに次の制約が付く。
 *
 *   1. **リフレッシュトークンが7日で失効する。** 月1回の生成なら「生成する前に繋ぎ直す」で
 *      回るが、**黙って0件になるのが一番まずい**ので、失効は必ず画面に出す
 *      （invalid_grant を専用のメッセージに変換している）
 *   2. **テストユーザーに登録したアカウントしか繋げない**（Cloud Console で1件ずつ追加、最大100）
 *   3. 認可画面に「確認されていないアプリ」の警告が出る
 *
 * 要求するスコープは2つとも読み取り専用で、**どちらもファイルの中身を読めない**。
 *   drive.metadata.readonly … ファイルの名前と更新時刻（本文は取得できない）
 *   drive.activity.readonly … 誰がいつ何をしたかの活動記録
 *
 * 中身を読めるスコープ（drive.readonly）は要求しない。稼働表に要るのは時刻であって
 * 文書の内容ではないし、「データをどこにも送らない」という訴求とも噛み合わない。
 */

const AUTH_BASE = env.GOOGLE_AUTH_BASE || 'https://accounts.google.com';
const TOKEN_BASE = env.GOOGLE_TOKEN_BASE || 'https://oauth2.googleapis.com';
export const USERINFO_BASE = env.GOOGLE_USERINFO_BASE || 'https://openidconnect.googleapis.com';
export const DRIVE_API_BASE = env.GOOGLE_DRIVE_API_BASE || 'https://www.googleapis.com';
export const DRIVE_ACTIVITY_API_BASE =
	env.GOOGLE_DRIVE_ACTIVITY_API_BASE || 'https://driveactivity.googleapis.com';

export const GOOGLE_SCOPES = [
	'https://www.googleapis.com/auth/drive.metadata.readonly',
	'https://www.googleapis.com/auth/drive.activity.readonly',
	'openid',
	'email'
].join(' ');

export const GOOGLE_STATE_COOKIE = 'worklog_google_state';

export const isGoogleOAuthConfigured = () =>
	Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);

function config(): { clientId: string; clientSecret: string } {
	const clientId = env.GOOGLE_CLIENT_ID?.trim();
	const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
	if (!clientId || !clientSecret) {
		throw new SourceError(
			'google',
			'Google の OAuth が未設定です（GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET）。'
		);
	}
	return { clientId, clientSecret };
}

export function authorizeUrl(redirectUri: string, state: string): string {
	const { clientId } = config();
	const params = new URLSearchParams({
		client_id: clientId,
		redirect_uri: redirectUri,
		response_type: 'code',
		scope: GOOGLE_SCOPES,
		state,
		// offline + consent の両方が要る。これが無いとリフレッシュトークンが返らず、
		// 2回目以降の認可では access_token しか来ない
		access_type: 'offline',
		prompt: 'consent',
		include_granted_scopes: 'true'
	});
	return `${AUTH_BASE}/o/oauth2/v2/auth?${params}`;
}

/** リフレッシュトークンが失効している。テストモードでは7日で必ずここに来る。 */
export class GoogleReauthRequired extends SourceError {
	constructor() {
		super(
			'google',
			'Google の連携の期限が切れています（審査前のため7日で失効します）。連携画面から繋ぎ直してください。'
		);
	}
}

interface TokenResponse {
	access_token?: string;
	refresh_token?: string;
	error?: string;
	error_description?: string;
}

async function token(body: Record<string, string>): Promise<TokenResponse> {
	const { clientId, clientSecret } = config();
	const res = await fetch(`${TOKEN_BASE}/token`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...body })
	});

	const json = (await res.json().catch(() => ({}))) as TokenResponse;

	if (!res.ok) {
		// 失効・取り消しはここに来る。利用者が自分で直せる案内に変える
		if (json.error === 'invalid_grant') throw new GoogleReauthRequired();
		throw new SourceError(
			'google',
			`Google の認可に失敗しました (HTTP ${res.status}): ${json.error_description ?? json.error ?? ''}`
		);
	}
	return json;
}

export interface GoogleTokens {
	accessToken: string;
	/** 認可のときだけ返る。更新のときは返らないので、既存のものを使い続ける。 */
	refreshToken?: string;
}

export async function exchangeCode(code: string, redirectUri: string): Promise<GoogleTokens> {
	const json = await token({ grant_type: 'authorization_code', code, redirect_uri: redirectUri });
	if (!json.access_token || !json.refresh_token) {
		throw new SourceError(
			'google',
			'Google のリフレッシュトークンを取得できませんでした。連携し直してください。'
		);
	}
	return { accessToken: json.access_token, refreshToken: json.refresh_token };
}

/**
 * アクセストークンを取り直す。
 *
 * **Jira と違ってリフレッシュトークンはローテーションしない。** 更新しても同じものが使え、
 * レスポンスに refresh_token は含まれない。保存し直す必要は無い。
 */
export async function refreshAccessToken(refreshToken: string): Promise<string> {
	const json = await token({ grant_type: 'refresh_token', refresh_token: refreshToken });
	if (!json.access_token) throw new GoogleReauthRequired();
	return json.access_token;
}

export interface GoogleAccount {
	/** Google アカウントの安定した ID。メールが変わっても不変なので接続の同一性に使う。 */
	sub: string;
	email: string;
}

export async function fetchAccount(accessToken: string): Promise<GoogleAccount> {
	const res = await fetch(`${USERINFO_BASE}/v1/userinfo`, {
		headers: { Authorization: `Bearer ${accessToken}` }
	});
	if (!res.ok) {
		throw new SourceError('google', `Google のアカウント情報を取得できませんでした (HTTP ${res.status})。`);
	}
	const json = (await res.json()) as { sub?: string; email?: string };
	if (!json.sub) throw new SourceError('google', 'Google のアカウント情報を取得できませんでした。');
	return { sub: json.sub, email: json.email ?? '' };
}
