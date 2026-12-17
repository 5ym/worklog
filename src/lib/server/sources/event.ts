/**
 * 稼働イベントの共通型。
 *
 * label は「その日なにをしていたか」を思い出すための**材料**。
 * 常駐先の稼働表には時間の隣に作業内容の欄があることが多く、そこを埋めるのに要る。
 *
 * **取るのは自分が書いた「作業の見出し」だけ。会話の本文は取らない。**
 *   取る   : コミットメッセージ / チケットの件名 / MR のタイトル / Slack のチャンネル名
 *   取らない: Slack のメッセージ本文 / チケットのコメント本文
 *
 * 見出しは本人が自分の作業を説明するために書いたもので、他人との会話ではない。
 * この線を越えると「監視ツールに見えた瞬間に不可逆で死ぬ」というリスクに直行する
 * （docs/decisions/0002）。
 */
export interface SourceEvent {
	ts: number;
	/**
	 * 細かいほうの見出し（コミットメッセージ・チケット件名など）。
	 * 稼働表の作業内容としては細かすぎることが多いので、既定では使わない。
	 */
	label?: string;
	/**
	 * 粗いほうの見出し＝**案件の単位**（リポジトリ・プロジェクト・チャンネル）。
	 *
	 * 常駐先の稼働表に書くのは「どの案件をやったか」であって、コミット1件ずつではない。
	 * 12件コミットした日に見出しが12行並んでも、結局まとめ直すことになる。
	 * なのでこちらを既定にする。
	 */
	group?: string;
}

/** 見出しは1行だけ・長すぎるものは切る（表に並べるので）。 */
export const MAX_LABEL_LENGTH = 80;

export function cleanLabel(raw: unknown): string | undefined {
	if (typeof raw !== 'string') return undefined;
	const line = raw.split('\n')[0].trim();
	if (!line) return undefined;
	return line.length > MAX_LABEL_LENGTH ? `${line.slice(0, MAX_LABEL_LENGTH)}…` : line;
}

export const byTs = (a: SourceEvent, b: SourceEvent) => a.ts - b.ts;
