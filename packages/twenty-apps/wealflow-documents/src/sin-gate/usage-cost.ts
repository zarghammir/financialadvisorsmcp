// What an answered call cost by Mistral's own usage figures, at the team’s configured prices (#637),
// never under Mistral's list price a unit.

import { MISTRAL_LIST_PRICES_USD } from './destinations.ts';

export type UsagePrices =
  | { kind: 'pages'; usdPerPage: number }
  | { kind: 'tokens'; usdPerMillionIn: number; usdPerMillionOut: number };

export type SettleBasis = 'usage' | 'no_usage' | 'implausible_usage';

// Each unit at the configured price, raised to Mistral's list price when that is lower. A call is
// reserved and settled on these same prices, so a price set too low cannot count a call under
// Mistral's bill, and the bound below compares like with like (CR-1 N1 on #718).
export const ocrUsdPerPage = (usdPerPage: number): number => Math.max(usdPerPage, MISTRAL_LIST_PRICES_USD.ocrPerPage);
export const chatUsdPerMillion = (prices: { usdPerMillionIn: number; usdPerMillionOut: number }) => ({
  usdPerMillionIn: Math.max(prices.usdPerMillionIn, MISTRAL_LIST_PRICES_USD.chatPerMillionIn),
  usdPerMillionOut: Math.max(prices.usdPerMillionOut, MISTRAL_LIST_PRICES_USD.chatPerMillionOut),
});

// The charge already counts high: one OCR page a call, input at two characters a token, output at
// its most, each at the prices above. An honest figure lands at or under it; one past twice it is
// not about this call (a unit mix-up, a total for the account), and settling on it would eat the
// month's cap for nothing, so it settles at the charge.
export const MOST_USAGE_OVER_CHARGE = 2;

// the body check lets one inline document out a call (destinations.ts)
const PAGES_SENT_A_CALL = 1;
// Mistral's tokenizer is not in this app; ids and digits split small, so this counts high
const CHARACTERS_A_TOKEN = 2;

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const isPrice = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;

export const estimateTokens = (serialized: string): number => Math.ceil(serialized.length / CHARACTERS_A_TOKEN);

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const parsed = (text: string): Record<string, unknown> => {
  try {
    return asRecord(JSON.parse(text));
  } catch {
    return {};
  }
};

// What the transport reserves a call at, at least, from the call itself (#732): its body and the
// prices it settles at, each unit raised to Mistral's list price by the helpers above. A caller's
// estimate can only raise it, so a caller that passes a price under the list, or no price, still
// reserves at list. A price that is not one counts as none. A chat body with no max_tokens counts
// its output at 0 here; the destination's floor still applies to it.
export const listChargeUsd = (path: string, body: string | undefined, prices: UsagePrices | undefined): number => {
  if (path === '/v1/ocr') {
    const usdPerPage = prices?.kind === 'pages' && isPrice(prices.usdPerPage) ? prices.usdPerPage : 0;
    return PAGES_SENT_A_CALL * ocrUsdPerPage(usdPerPage);
  }
  if (path === '/v1/chat/completions' && body !== undefined) {
    const tokenPrices =
      prices?.kind === 'tokens' && isPrice(prices.usdPerMillionIn) && isPrice(prices.usdPerMillionOut)
        ? prices
        : { usdPerMillionIn: 0, usdPerMillionOut: 0 };
    const { usdPerMillionIn, usdPerMillionOut } = chatUsdPerMillion(tokenPrices);
    const maxTokens = parsed(body).max_tokens;
    const tokensOut = isCount(maxTokens) ? maxTokens : 0;
    return (estimateTokens(body) * usdPerMillionIn + tokensOut * usdPerMillionOut) / 1_000_000;
  }
  return 0;
};

// undefined when the answer carries no usable figure or the prices do not fit the path
export const usageCostUsd = (path: string, text: string, prices: UsagePrices | undefined): number | undefined => {
  if (prices === undefined) return undefined;
  const answer = parsed(text);
  if (path === '/v1/ocr' && prices.kind === 'pages' && isPrice(prices.usdPerPage)) {
    const pages = asRecord(answer.usage_info).pages_processed;
    // fewer pages than the one sent is not a figure for this call (CR-1 N2 on #718)
    if (!isCount(pages) || pages < PAGES_SENT_A_CALL) return undefined;
    return pages * ocrUsdPerPage(prices.usdPerPage);
  }
  if (path === '/v1/chat/completions' && prices.kind === 'tokens') {
    if (!isPrice(prices.usdPerMillionIn) || !isPrice(prices.usdPerMillionOut)) return undefined;
    const usage = asRecord(answer.usage);
    if (!isCount(usage.prompt_tokens) || !isCount(usage.completion_tokens)) return undefined;
    const { usdPerMillionIn, usdPerMillionOut } = chatUsdPerMillion(prices);
    return (usage.prompt_tokens * usdPerMillionIn + usage.completion_tokens * usdPerMillionOut) / 1_000_000;
  }
  return undefined;
};

const isAmount = (usd: number): boolean => Number.isFinite(usd) && usd >= 0;

// A figure up to the bound settles in full, above the charge too: the ledger never clips it to what
// was reserved, and the month's sum counts it.
export const settledUsd = (chargeUsd: number, usageUsd: number | undefined): { usd: number; basis: SettleBasis } => {
  if (usageUsd === undefined || !isAmount(usageUsd)) return { usd: chargeUsd, basis: 'no_usage' };
  if (usageUsd <= chargeUsd * MOST_USAGE_OVER_CHARGE) return { usd: usageUsd, basis: 'usage' };
  return { usd: chargeUsd, basis: 'implausible_usage' };
};
