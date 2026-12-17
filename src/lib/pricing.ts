import { FREE_CONNECTION_LIMIT } from './worklog/entitlement';

/** 料金表の内容。画面と LP で同じ文言を使うためここに集約する。 */

export { FREE_CONNECTION_LIMIT };

/** Pro の月額 (税別)。Stripe の Price はこの額で、消費税は Checkout の automatic_tax が足す */
export const PRO_PRICE_JPY = 300;

/** 消費税率 */
export const CONSUMPTION_TAX_RATE = 0.1;

/**
 * Pro の月額 (税込)。**画面に出す値段はこちら。** 消費者に見せる値段は税込で出す (総額表示、消費税法 63 条)。
 * 国内の利用者への請求額 (税別 + Stripe Tax の 10%) と同じになる
 */
export const PRO_PRICE_JPY_INCL_TAX = Math.round(
	PRO_PRICE_JPY * (1 + CONSUMPTION_TAX_RATE)
);

export interface PlanFeature {
	label: string;
	free: string | boolean;
	pro: string | boolean;
}

/** 料金表。**実装済みの機能だけを載せる。**有料ページに未実装の機能を書かない。 */
export const PLAN_FEATURES: PlanFeature[] = [
	{ label: '稼働表を生成', free: true, pro: true },
	{ label: '連携できるサービス', free: `${FREE_CONNECTION_LIMIT}つまで`, pro: '無制限' },
	{ label: '複数ワークスペース・複数事業所の合算', free: false, pro: true },
	{ label: '対象期間', free: '今月＋先月', pro: '全期間' },
	{ label: 'Excel / CSV / TSV の出力', free: true, pro: true },
	{ label: '生成回数・推定パラメータの再計算', free: '無制限', pro: '無制限' }
];
