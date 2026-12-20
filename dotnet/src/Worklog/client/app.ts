// 画面のふるまい (bun build で wwwroot/app.js に圧縮して埋め込む)。どれも data 属性で付け、JS が無くてもフォームとリンクはそのまま動く。
// CSP が script-src 'self' なので、画面に script を直に書かずここに集める

// ---- ブラウザで起きたエラーをサーバーへ送る (旧 hooks.client.ts) ----
// 画面が壊れて操作できなくなった人のことは、送らないと誰も知りようがない。
// ここで例外を出すと自分を呼び戻して止まらなくなるので、全部握りつぶす

/** 1 回のページ読み込みで送る上限。壊れたループで撃ち続けないため */
const MAX_PER_PAGE = 5;
let sent = 0;
/** 同じものを何度も送らない。鍵は文言とパスだけ (行番号はビルドで変わる) */
const seen = new Set<string>();

type Described = { message: string; stack?: string };

function report(
  input: Described & { kind: "error" | "unhandledrejection" },
): void {
  try {
    if (sent >= MAX_PER_PAGE) return;
    const path = location.pathname;
    const key = `${input.kind}|${path}|${input.message}`;
    if (seen.has(key)) return;
    seen.add(key);
    sent++;
    // keepalive: 遷移や離脱の途中で捨てられないように
    fetch("/api/client-error", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...input, path, ua: navigator.userAgent }),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // 記録の失敗で画面を巻き込まない
  }
}

/** Error 以外 (文字列や DOM の Event) も投げられるので、何が来ても文字にする */
function describe(value: unknown): Described {
  if (value instanceof Error)
    return { message: `${value.name}: ${value.message}`, stack: value.stack };
  if (typeof value === "string") return { message: value };
  try {
    // undefined や関数は JSON にならず undefined が返る
    return {
      message: (JSON.stringify(value) as string | undefined) ?? String(value),
    };
  } catch {
    return { message: String(value) };
  }
}

window.addEventListener("error", (e) => {
  // リソースの読み込み失敗 (img/script) も error が来るが例外ではない
  if (!(e instanceof ErrorEvent)) return;
  report({ ...describe(e.error ?? e.message), kind: "error" });
});
window.addEventListener("unhandledrejection", (e) => {
  report({ ...describe(e.reason), kind: "unhandledrejection" });
});

// ---- アカウントのメニュー (details[data-menu]) ----
// details は自前で閉じないと開きっぱなしになる。外のクリックと Esc で閉じる。
// 中のクリックは触らない (ログアウトの送信を邪魔しない)
window.addEventListener("click", (e) => {
  for (const menu of document.querySelectorAll<HTMLDetailsElement>(
    "details[data-menu][open]",
  )) {
    if (e.target instanceof Node && !menu.contains(e.target)) menu.open = false;
  }
});
window.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  for (const menu of document.querySelectorAll<HTMLDetailsElement>(
    "details[data-menu][open]",
  ))
    menu.open = false;
});

// ---- 取り消せない操作の確認 (form[data-confirm]) ----
document.addEventListener("submit", (e) => {
  const form = e.target;
  if (!(form instanceof HTMLFormElement) || !form.dataset.confirm) return;
  if (!confirm(form.dataset.confirm)) e.preventDefault();
});

// ---- 送信中のボタン (form[data-submitting]、旧 submitting.ts) ----
// 時間のかかるフォームだけに付ける。押したボタンに回るものを出し、そのフォームのボタンを押せなくする (二度押しさせない)。
// 確認 (data-confirm) で取りやめたものは回さない (登録順で確認の後に動く)
document.addEventListener("submit", (e) => {
  const form = e.target;
  if (
    e.defaultPrevented ||
    !(form instanceof HTMLFormElement) ||
    !form.hasAttribute("data-submitting")
  )
    return;
  const buttons = [...form.querySelectorAll("button")];
  // Enter で送ったときは押されたものが無いので、最初の送信ボタンに出す
  const pressed =
    e.submitter instanceof HTMLButtonElement
      ? e.submitter
      : (buttons.find((b) => b.type === "submit") ?? null);
  pressed?.setAttribute("aria-busy", "true");
  // その場で disabled にすると押したボタンの name/value が送られなくなるので、送信が始まってから
  setTimeout(() => {
    for (const b of buttons) b.disabled = true;
  });
});
// 戻るで bfcache から戻ったとき、押せないまま残さない
window.addEventListener("pageshow", (e) => {
  if (!e.persisted) return;
  for (const form of document.querySelectorAll("form[data-submitting]")) {
    for (const b of form.querySelectorAll("button")) {
      b.disabled = false;
      b.removeAttribute("aria-busy");
    }
  }
});

// ---- 流して返した後半を差し込む (template[data-fill] → [data-slot]) ----
// 稼働表と日報は集計を待たずに本体を返し、末尾の template で後から届ける。
// module の script は文書を読み終えてから動くので、ここに来た時点で template は届いている
for (const t of document.querySelectorAll<HTMLTemplateElement>(
  "template[data-fill]",
)) {
  document.querySelector("[data-slot]")?.replaceWith(t.content);
  t.remove();
}

// ---- 日時をブラウザの時刻帯で書き直す (time[data-local][data-ts]) ----
// サーバーはサーバーの時刻帯で書いておく (JS が無くても読める)。旧画面と同じく ja-JP の書式
for (const el of document.querySelectorAll<HTMLTimeElement>(
  "time[data-local][data-ts]",
)) {
  const d = new Date(Number(el.dataset.ts) * 1000);
  el.dateTime = d.toISOString();
  el.textContent =
    el.dataset.local === "date"
      ? d.toLocaleDateString("ja-JP")
      : d.toLocaleString("ja-JP");
}

// ---- 連携の画面を見た記録 ([data-connect-seen]) ----
// 描いた後に送る (サーバーの load で記録すると hover の先読みでも入る)。失敗しても画面には出さない
// 旧画面は接続のフォーム (data-submitting) を use:enhance で送り、画面も URL もそのままだった。
// ここでは素の POST なので、その結果の画面ではアクション名を URL から外し、見た記録も送らない
const action = [...new URLSearchParams(location.search).keys()].find((k) =>
  k.startsWith("/"),
);
const enhanced =
  action !== undefined &&
  document.querySelector(
    `form[data-submitting][action="?${CSS.escape(action)}"]`,
  ) !== null;
if (enhanced) {
  const url = new URL(location.href);
  url.searchParams.delete(action);
  history.replaceState(history.state, "", url.pathname + url.search + url.hash);
} else if (document.querySelector("[data-connect-seen]")) {
  fetch("/connect/seen", { method: "POST" }).catch(() => {});
}

// ---- 稼働表の出力 ([data-outs] のコピー・ダウンロード・印刷) と日報の下書き ----
// 中身は data 属性に JSON の文字列で持つ (タブと改行をそのまま運ぶ)

/** 押したボタンだけ「コピーしました」にして 2 秒で戻す (ボタンが複数あるので自分の分だけ) */
async function copyText(
  button: HTMLButtonElement,
  text: string,
): Promise<void> {
  await navigator.clipboard.writeText(text);
  button.dataset.label ??= button.textContent;
  button.textContent = "コピーしました";
  clearTimeout(Number(button.dataset.timer));
  button.dataset.timer = String(
    setTimeout(() => {
      button.textContent = button.dataset.label ?? "";
    }, 2000),
  );
}

function download(content: BlobPart, filename: string, mime: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/** 提出用の Excel。サーバーで作った base64 をバイト列に戻すだけ */
function fromBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

document.addEventListener("click", (e) => {
  const button =
    e.target instanceof Element ? e.target.closest("button") : null;
  if (!button) return;
  const outs = button.closest<HTMLElement>("[data-outs]")?.dataset;
  const json = (key: string): string =>
    JSON.parse(outs?.[key] ?? '""') as string;
  const month = outs?.month;

  if (button.dataset.copy === "tsv" || button.dataset.copy === "notes") {
    void copyText(button, json(button.dataset.copy));
  } else if (button.dataset.copy === "nippou") {
    const text = button
      .closest("dialog, .stack")
      ?.querySelector("[data-nippou-text]");
    if (text instanceof HTMLTextAreaElement) void copyText(button, text.value);
  } else if (button.dataset.download === "tsv") {
    download(
      json("tsv"),
      `worklog-${month}-paste.tsv`,
      "text/tab-separated-values;charset=utf-8",
    );
  } else if (button.dataset.download === "csv") {
    download(json("csv"), `worklog-${month}.csv`, "text/csv;charset=utf-8");
  } else if (button.dataset.download === "xlsx") {
    download(
      fromBase64(outs?.xlsx ?? ""),
      `worklog-${month}.xlsx`,
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
  } else if (button.hasAttribute("data-print")) {
    window.print();
  } else if (button.dataset.nippou !== undefined) {
    // 行の「日報」: その日の下書きをダイアログに入れて開く
    const dialog = document.querySelector("dialog[data-nippou-dialog]");
    if (!(dialog instanceof HTMLDialogElement)) return;
    const date = dialog.querySelector("[data-nippou-date]");
    const text = dialog.querySelector("[data-nippou-text]");
    if (date) date.textContent = button.dataset.date ?? "";
    if (text instanceof HTMLTextAreaElement) text.value = button.dataset.nippou;
    dialog.showModal();
  }
});

// 素の dialog は背景を押しても閉じない。背景 (dialog 自身) を押したら閉じる
document.addEventListener("click", (e) => {
  if (
    e.target instanceof HTMLDialogElement &&
    e.target.hasAttribute("data-nippou-dialog")
  )
    e.target.close();
});
