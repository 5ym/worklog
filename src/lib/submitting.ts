import { tick } from 'svelte';
import { enhance, type SubmitFunction } from '$app/forms';

/**
 * `use:enhance` の代わり。**送信中は押したボタンの上に回るものを出し**、
 * そのフォームのボタンを押せなくする。
 *
 * 付けるのは**時間のかかるフォームだけ**（連携画面の接続。外部 API でトークンを
 * 確かめるので数秒かかる）。素の POST のままだと、押してもブラウザのタブが回るだけで
 * 画面は何も変わらず、二度押しできてしまう。待ち時間は画面上端のバーではなく
 * 押したボタンに出す（+layout.svelte のコメント）。
 *
 * JS が無いときは素の POST として動く（enhance はそういうもの）。
 *
 * 回るものの見た目と、**幅を動かさない**ための細工は app.css の「送信中のボタン」。
 */
export function submitting(node: HTMLFormElement, submit?: SubmitFunction) {
	// 型引数は `SubmitFunction` の既定に揃える。省くと `| undefined` 側に推論され、after に渡せない
	return enhance<Record<string, unknown>, Record<string, unknown>>(node, async (input) => {
		const buttons = [...node.querySelectorAll('button')];
		/*
		 * 出すのは**押したボタン**。Enter で送ったときは押されたものが無いので、
		 * そのフォームの最初の送信ボタンに出す（見ている人が待つのはそこ）
		 */
		const pressed =
			input.submitter instanceof HTMLButtonElement
				? input.submitter
				: (buttons.find((button) => button.type === 'submit') ?? null);
		// 押せなくするとフォーカスが外れるので、終わったら戻す先を覚えておく
		const focused = document.activeElement;
		pressed?.setAttribute('aria-busy', 'true');
		for (const button of buttons) button.disabled = true;

		const release = () => {
			pressed?.removeAttribute('aria-busy');
			for (const button of buttons) button.disabled = false;
			// 押せなくした拍子に外れたフォーカスを戻す。成功してフォームごと消えたときは戻さない
			if (
				focused instanceof HTMLElement &&
				focused.isConnected &&
				(document.activeElement === null || document.activeElement === document.body)
			) {
				focused.focus();
			}
		};

		/*
		 * 呼び出し側の submit は async でもよい（SubmitFunction は MaybePromise を返せる）。
		 * await せずに受けると Promise が後片付けの関数に見えず、黙って update() に
		 * 落ちるので先に解いておく。取りやめ（cancel）や例外のときは送信が起きず
		 * 下の後片付けも呼ばれないので、ここで戻す。押せないまま残るのを防ぐ
		 */
		let cancelled = false;
		const cancel = input.cancel;
		let after: Awaited<ReturnType<SubmitFunction>>;
		try {
			after = await submit?.({
				...input,
				cancel: () => {
					cancelled = true;
					cancel();
				},
			});
		} catch (error) {
			release();
			throw error;
		}
		if (cancelled) {
			release();
			return;
		}

		return async (options) => {
			try {
				// 先に止めると、止まってから一拍おいて画面が変わる。
				// 新しい内容が描き終わるまで回したままにする
				if (typeof after === 'function') await after(options);
				else await options.update();
				await tick();
			} finally {
				release();
			}
		};
	});
}
