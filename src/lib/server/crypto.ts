import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { encryptionKey } from './env';

/**
 * ユーザーの Slack トークン(xoxp-)を保存時暗号化する。AES-256-GCM。
 * 形式: v1.<iv(base64)>.<authTag(base64)>.<ciphertext(base64)>
 *
 * 平文で持たない理由は明確で、預かっているのは「本人の Slack メッセージを検索できる鍵」だから。
 * DB が漏れただけでは使えない状態にしておく。
 */

const VERSION = 'v1';

export function encryptSecret(plaintext: string): string {
	const iv = randomBytes(12);
	const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
	const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
	return [VERSION, iv.toString('base64'), cipher.getAuthTag().toString('base64'), ct.toString('base64')].join(
		'.'
	);
}

export function decryptSecret(stored: string): string {
	const [version, ivB64, tagB64, ctB64] = stored.split('.');
	if (version !== VERSION) throw new Error(`未知の暗号化バージョン: ${version}`);
	const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(ivB64, 'base64'));
	decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
	return Buffer.concat([decipher.update(Buffer.from(ctB64, 'base64')), decipher.final()]).toString(
		'utf8'
	);
}

export function randomId(bytes = 16): string {
	return randomBytes(bytes).toString('hex');
}
