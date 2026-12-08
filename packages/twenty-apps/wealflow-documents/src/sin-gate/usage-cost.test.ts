import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { MISTRAL_LIST_PRICES_USD } from './destinations.ts';
import {
  chatUsdPerMillion,
  estimateTokens,
  listChargeUsd,
  MOST_USAGE_OVER_CHARGE,
  ocrUsdPerPage,
  settledUsd,
  usageCostUsd,
} from './usage-cost.ts';

const OCR = '/v1/ocr';
const CHAT = '/v1/chat/completions';
// both above Mistral's list prices, so these figures are the configured prices' own
const PAGES = { kind: 'pages' as const, usdPerPage: 0.005 };
const TOKENS = { kind: 'tokens' as const, usdPerMillionIn: 2, usdPerMillionOut: 6 };

const ocrAnswer = (usageInfo: unknown) => JSON.stringify({ pages: [], usage_info: usageInfo });
const chatAnswer = (usage: unknown) => JSON.stringify({ choices: [], usage });

describe('what an answer cost by its own usage (#637)', () => {
  it('prices the OCR pages and the chat tokens Mistral counted', () => {
    const page = usageCostUsd(OCR, ocrAnswer({ pages_processed: 1 }), PAGES);
    assert.equal(page, 0.005);
    const usd = (1000 * 2 + 200 * 6) / 1_000_000;
    const cost = usageCostUsd(CHAT, chatAnswer({ prompt_tokens: 1000, completion_tokens: 200 }), TOKENS);
    assert.equal(cost, usd);
  });

  it('gives no figure for a missing or malformed usage', () => {
    // one page goes out a call, so 0 pages counted is not a figure for it (CR-1 N2 on #718)
    const broken: unknown[] = [undefined, null, {}, { pages_processed: 0 }, { pages_processed: -1 }];
    broken.push({ pages_processed: 1.5 }, { pages_processed: '1' });
    for (const usageInfo of broken) {
      assert.equal(usageCostUsd(OCR, ocrAnswer(usageInfo), PAGES), undefined, JSON.stringify(usageInfo));
    }
    for (const usage of [
      undefined,
      { prompt_tokens: 1000 },
      { completion_tokens: 200 },
      { prompt_tokens: -1, completion_tokens: 200 },
      { prompt_tokens: 1000, completion_tokens: Number.MAX_VALUE },
      { prompt_tokens: '1000', completion_tokens: 200 },
    ]) {
      assert.equal(usageCostUsd(CHAT, chatAnswer(usage), TOKENS), undefined, JSON.stringify(usage));
    }
    for (const text of ['', 'not json', '[]', 'null']) assert.equal(usageCostUsd(CHAT, text, TOKENS), undefined);
  });

  it('gives no figure without prices, with prices for the other path, or with a price that is not one', () => {
    const answer = chatAnswer({ prompt_tokens: 1000, completion_tokens: 200 });
    assert.equal(usageCostUsd(CHAT, answer, undefined), undefined);
    assert.equal(usageCostUsd(CHAT, answer, PAGES), undefined);
    assert.equal(usageCostUsd(OCR, ocrAnswer({ pages_processed: 1 }), TOKENS), undefined);
    // the path decides which figure is read, not the prices alone (CR-1 N3 on #718)
    assert.equal(usageCostUsd(CHAT, ocrAnswer({ pages_processed: 1 }), PAGES), undefined);
    const chatUsageOnOcr = JSON.stringify({ usage: { prompt_tokens: 1000, completion_tokens: 200 } });
    assert.equal(usageCostUsd(OCR, chatUsageOnOcr, TOKENS), undefined);
    for (const price of [0, -2, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.equal(usageCostUsd(CHAT, answer, { ...TOKENS, usdPerMillionIn: price }), undefined);
      assert.equal(usageCostUsd(OCR, ocrAnswer({ pages_processed: 1 }), { ...PAGES, usdPerPage: price }), undefined);
    }
  });
});

describe('a price set under Mistral’s list price (CR-1 B1 on #718)', () => {
  const LIST = MISTRAL_LIST_PRICES_USD;

  it('prices an OCR page at the list price when the configured one is lower, a slipped decimal or worse', () => {
    for (const usdPerPage of [0.001, 0.0001, 0.000001]) {
      const cost = usageCostUsd(OCR, ocrAnswer({ pages_processed: 1 }), { kind: 'pages', usdPerPage });
      assert.equal(cost, LIST.ocrPerPage);
    }
  });

  it('prices chat tokens in and out at the list price when the configured one is lower', () => {
    const answer = chatAnswer({ prompt_tokens: 20_000, completion_tokens: 2_000 });
    const low = { kind: 'tokens' as const, usdPerMillionIn: 0.001, usdPerMillionOut: 0.003 };
    const atList = (20_000 * LIST.chatPerMillionIn + 2_000 * LIST.chatPerMillionOut) / 1_000_000;
    assert.equal(usageCostUsd(CHAT, answer, low), atList);
    // each side on its own: a low price in, a high one out
    const mixed = { ...low, usdPerMillionOut: 6 };
    assert.equal(usageCostUsd(CHAT, answer, mixed), (20_000 * LIST.chatPerMillionIn + 2_000 * 6) / 1_000_000);
  });

  it('control: a configured price above the list price still counts', () => {
    const page = usageCostUsd(OCR, ocrAnswer({ pages_processed: 1 }), { kind: 'pages', usdPerPage: 0.0045 });
    assert.equal(page, 0.0045);
    const usd = usageCostUsd(CHAT, chatAnswer({ prompt_tokens: 1000, completion_tokens: 200 }), TOKENS);
    assert.equal(usd, (1000 * 2 + 200 * 6) / 1_000_000);
  });

  it('gives the reserve the same prices a unit, each side of chat on its own (CR-1 N1 on #718)', () => {
    assert.equal(ocrUsdPerPage(0.001), LIST.ocrPerPage);
    assert.equal(ocrUsdPerPage(0.005), 0.005);
    const raised = { usdPerMillionIn: LIST.chatPerMillionIn, usdPerMillionOut: 6 };
    assert.deepEqual(chatUsdPerMillion({ usdPerMillionIn: 0.001, usdPerMillionOut: 6 }), raised);
    const dear = { usdPerMillionIn: 2, usdPerMillionOut: 6 };
    assert.deepEqual(chatUsdPerMillion(dear), dear);
  });
});

describe('what an entry settles at (#637)', () => {

  it('settles on the usage, under the charge or up to twice it', () => {
    assert.deepEqual(settledUsd(0.002, 0.001), { usd: 0.001, basis: 'usage' });
    assert.deepEqual(settledUsd(0.002, 0), { usd: 0, basis: 'usage' });
    assert.deepEqual(settledUsd(0.002, 0.002 * MOST_USAGE_OVER_CHARGE), { usd: 0.004, basis: 'usage' });
  });

  it('settles in full above the charge up to twice it, never clipped to it (PM on CR-1 B1, #718)', () => {
    assert.deepEqual(settledUsd(0.002, 0.003), { usd: 0.003, basis: 'usage' });
  });

  it('control: settles on the charge with no usage, a negative or unreal one, or one past twice the charge', () => {
    for (const usage of [undefined, -0.001, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.deepEqual(settledUsd(0.002, usage), { usd: 0.002, basis: 'no_usage' });
    }
    assert.deepEqual(settledUsd(0.002, 0.0041), { usd: 0.002, basis: 'implausible_usage' });
  });
});

describe('what the transport reserves a call at, at least (#732)', () => {
  const LIST_PRICES = MISTRAL_LIST_PRICES_USD;
  const chatBody = (maxTokens: unknown) => JSON.stringify({ model: 'mistral-small-latest', prompt: 'hello', max_tokens: maxTokens });

  it('counts tokens at two characters each, rounded up', () => {
    assert.equal(estimateTokens(''), 0);
    assert.equal(estimateTokens('abc'), 2);
    assert.equal(estimateTokens('abcd'), 2);
  });

  it('charges an OCR call one page at the configured price, raised to the list price', () => {
    assert.equal(listChargeUsd(OCR, undefined, PAGES), 0.005);
    assert.equal(listChargeUsd(OCR, undefined, { kind: 'pages', usdPerPage: 0.001 }), LIST_PRICES.ocrPerPage);
  });

  it('charges a chat call its body in and its max_tokens out, each side raised to the list price', () => {
    const body = chatBody(1000);
    const tokensIn = Math.ceil(body.length / 2);
    assert.equal(listChargeUsd(CHAT, body, TOKENS), (tokensIn * 2 + 1000 * 6) / 1_000_000);
    const lowIn = { kind: 'tokens' as const, usdPerMillionIn: 0.001, usdPerMillionOut: 6 };
    assert.equal(listChargeUsd(CHAT, body, lowIn), (tokensIn * LIST_PRICES.chatPerMillionIn + 1000 * 6) / 1_000_000);
  });

  it('charges at list with no prices, prices for the other path, or a price that is not one', () => {
    const body = chatBody(1000);
    const chatAtList = (Math.ceil(body.length / 2) * LIST_PRICES.chatPerMillionIn + 1000 * LIST_PRICES.chatPerMillionOut) / 1_000_000;
    for (const prices of [undefined, PAGES, { ...TOKENS, usdPerMillionIn: Number.NaN }, { ...TOKENS, usdPerMillionOut: -1 }]) {
      assert.equal(listChargeUsd(CHAT, body, prices), chatAtList, JSON.stringify(prices));
    }
    for (const prices of [undefined, TOKENS, { ...PAGES, usdPerPage: Number.NaN }, { ...PAGES, usdPerPage: Number.POSITIVE_INFINITY }]) {
      assert.equal(listChargeUsd(OCR, undefined, prices), LIST_PRICES.ocrPerPage, JSON.stringify(prices));
    }
  });

  it('counts no output for a chat body without a usable max_tokens, and nothing on another path', () => {
    for (const maxTokens of [undefined, -1, 1.5, '1000']) {
      const body = chatBody(maxTokens);
      assert.equal(listChargeUsd(CHAT, body, TOKENS), (Math.ceil(body.length / 2) * 2) / 1_000_000, String(maxTokens));
    }
    assert.equal(listChargeUsd(CHAT, undefined, TOKENS), 0);
    assert.equal(listChargeUsd('/v1/files', '{}', TOKENS), 0);
  });
});
