import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import type { Network, ShownPage, ShownWord } from '../sin-gate/gate.ts';
import { MISTRAL_LIST_PRICES_USD } from '../sin-gate/destinations.ts';
import { SinGateRefusedError } from '../sin-gate/errors.ts';
import { LISTED_SHAPES, NOT_A_SIN } from '../sin-gate/listed-shapes.ts';
import { redactPage } from '../sin-gate/redact.ts';
import { loadRecording, replayNetwork } from '../sin-gate/replay.ts';
import { SIN_TOKEN } from '../sin-gate/sin-rule.ts';
import { fakeSpendClient } from '../sin-gate/fake-spend-client.ts';
import { createSpendLedger, MONTHLY_CAP_VARIABLE, SPEND, WaitingForBudgetError } from '../sin-gate/spend.ts';
import { OCR_PRICE_VARIABLE } from './ocr-price.ts';
import { CLAUDE_ADAPTER_KEY_VARIABLE, CLAUDE_LOCAL_PROVIDER, MODEL_PROVIDER_VARIABLE } from '../sin-gate/destinations.ts';
import {
  CLAUDE_OCR_REQUEST_TIMEOUT_MS,
  locateValue,
  NO_BOX,
  OCR_MODEL,
  OCR_REQUEST_TIMEOUT_MS,
  OcrFailedError,
  ocrRequestTimeoutMs,
  readPageText,
  REDACTION_LEAK_SUSPECTED,
} from './read-page-text.ts';

// Synthetic only: CRA's published sample SIN.
const SAMPLE_SIN = '046454286';
const PRICE = { [OCR_PRICE_VARIABLE]: '0.002' };
// a page reserves and settles at Mistral's list price, above the 0.002 floor (CR-1 B1 and N1 on #718)
const LIST_PAGE_USD = MISTRAL_LIST_PRICES_USD.ocrPerPage;

// a live call needs its key (CR-1 B1 on #561)
process.env.MISTRAL_API_KEY = 'synthetic-test-key';

// callOutside meets the one ledger only (CR-1 B2 on #561); its entries go to a fake here
const LEDGER = fakeSpendClient();
mock.method(SPEND, 'reserve', createSpendLedger({ makeClient: () => LEDGER.client }).reserve);

const usdIn = (status: string): number =>
  LEDGER.entries.filter((entry) => entry.status === status).reduce((total, entry) => total + entry.chargeUsd, 0);

// a test reads what it added
const spendSince = (): { spent: () => number; reserved: () => number } => {
  const start = usdIn('SETTLED');
  const round = (usd: number): number => Math.round(usd * 1e9) / 1e9;
  return { spent: () => round(usdIn('SETTLED') - start), reserved: () => usdIn('RESERVED') };
};

const word = (text: string, line: string, boxX: number, boxY = 0.25): ShownWord => ({
  text,
  line,
  boxX,
  boxY,
  boxWidth: 0.1,
  boxHeight: 0.125,
});

const clearedPage = (words: ShownWord[] = []): ShownPage => {
  const { dataUrl } = redactPage({
    width: 40,
    height: 30,
    pixels: new Uint8Array(40 * 30 * 4).fill(255),
    words: [{ id: 'w0', text: 'Statement', line: 'l1', box: [2, 2, 20, 8] }],
  });
  return { pageNumber: 2, dataUrl, widthPx: 40, heightPx: 30, words };
};

type Sent = { url: string; body: Record<string, unknown> };

// answers in order; each answer is a status and body, or an error the network throws
const scripted = (answers: Array<{ status: number; body: unknown } | Error>): { network: Network; sent: Sent[] } => {
  const sent: Sent[] = [];
  const network: Network = async (url, init) => {
    sent.push({ url, body: JSON.parse(init.body ?? 'null') });
    const answer = answers[sent.length - 1];
    if (answer === undefined || answer instanceof Error) throw answer ?? new Error('no answer left');
    return { status: answer.status, text: async () => JSON.stringify(answer.body) };
  };
  return { network, sent };
};

const answerWith = (markdown: string, blocks: unknown[] = [], dimensions: unknown = { width: 1600, height: 1200 }) => ({
  status: 200,
  body: { pages: [{ index: 0, markdown, dimensions, blocks }], model: OCR_MODEL, usage_info: { pages_processed: 1 } },
});

const quietLog = (): { logger: { info: (line: string) => void }; lines: string[] } => {
  const lines: string[] = [];
  return { logger: { info: (line) => lines.push(line) }, lines };
};

const waits: number[] = [];
const wait = async (milliseconds: number): Promise<void> => {
  waits.push(milliseconds);
};

describe('reading a cleared page with Mistral OCR', () => {
  let savedCap: string | undefined;

  beforeEach(() => {
    waits.length = 0;
    savedCap = process.env[MONTHLY_CAP_VARIABLE];
    delete process.env[MONTHLY_CAP_VARIABLE];
  });

  afterEach(() => {
    if (savedCap === undefined) delete process.env[MONTHLY_CAP_VARIABLE];
    else process.env[MONTHLY_CAP_VARIABLE] = savedCap;
  });

  it('sends the page inline to the US endpoint and gives back text and boxes as fractions', async () => {
    const replay = replayNetwork([loadRecording('mistral', '/v1/ocr', 'synthetic-slip')]);
    const sent: Sent[] = [];
    const network: Network = (url, init) => {
      sent.push({ url, body: JSON.parse(init.body ?? 'null') });
      return replay(url, init);
    };
    const ledger = spendSince();
    const { logger, lines } = quietLog();
    const page = clearedPage();

    const text = await readPageText(page, 'request-1', { network, logger, environment: PRICE, wait });

    assert.equal(sent.length, 1);
    assert.equal(sent[0].url, 'https://api.us.mistral.ai/v1/ocr');
    assert.deepEqual(sent[0].body, {
      model: OCR_MODEL,
      document: { type: 'image_url', image_url: page.dataUrl },
      include_blocks: true,
      include_image_base64: false,
    });
    assert.equal(replay.unused(), 0);
    assert.equal(text.pageNumber, 2);
    assert.match(text.text, /Box 13 Interest/);
    assert.deepEqual(text.flags, []);
    assert.deepEqual(text.blocks.map((block) => block.kind), ['title', 'text']);
    assert.deepEqual(text.blocks[1].box, { boxX: 0.1, boxY: 0.25, boxWidth: 0.8, boxHeight: 0.05 });
    assert.equal(ledger.spent(), LIST_PAGE_USD);
    const events = lines.map((line) => JSON.parse(line));
    const done = events.find((event) => event.event === 'ocr_page_done');
    assert.deepEqual(
      { attempts: done.attempts, blocks: done.blocks, boxedBlocks: done.boxedBlocks, textRunsMasked: done.textRunsMasked },
      { attempts: 1, blocks: 2, boxedBlocks: 2, textRunsMasked: 0 },
    );
    assert.deepEqual(events.find((event) => event.event === 'ocr_cost'), {
      event: 'ocr_cost',
      requestId: 'request-1',
      pageNumber: 2,
      pagesBilled: 1,
      // the configured 0.002 is under the list price, so the page counts at list (#732)
      usd: LIST_PAGE_USD,
    });
    assert.equal(lines.join('').includes('Interest'), false, 'no page text in a log line');
  });

  it('masks a SIN Mistral read on the cleared page and flags the page, with no value logged', async () => {
    const { network } = scripted([
      answerWith(`SIN 046 454 286 and comb 0 4 6 4 5 4 2 8 6`, [
        { type: 'text', top_left_x: 0, top_left_y: 0, bottom_right_x: 800, bottom_right_y: 60, content: `Social insurance number ${SAMPLE_SIN}` },
      ]),
    ]);
    const { logger, lines } = quietLog();

    const text = await readPageText(clearedPage(), 'request-1', { network, logger, environment: PRICE, wait });

    assert.deepEqual(text.flags, [REDACTION_LEAK_SUSPECTED]);
    const everything = JSON.stringify(text) + lines.join('');
    assert.equal(everything.replace(/[^0-9]/g, '').includes(SAMPLE_SIN), false);
    assert.equal(text.text.includes(SIN_TOKEN), true);
    assert.equal(JSON.parse(lines.find((line) => line.includes('ocr_page_done')) ?? '{}').textRunsMasked, 3);
    // #977: each masked run's rule, the part of the answer it sat in, and its picture
    assert.deepEqual(text.refusalCauses, [
      { code: 'three_groups_in_text_block', shape: 'ddddddddd' },
      { code: 'three_groups_in_page_text', shape: 'ddd_ddd_ddd' },
      { code: 'comb_in_page_text', shape: 'd_d_d_d_d_d_d_d_d' },
    ]);
  });

  it('gives no refusal cause for an answer with nothing masked (#977)', async () => {
    const { network } = scripted([answerWith('Total income 1,234.56')]);
    const text = await readPageText(clearedPage(), 'request-1', { network, logger: quietLog().logger, environment: PRICE, wait });
    assert.deepEqual([text.flags, 'refusalCauses' in text], [[], false]);
  });

  // CR-2 B1 on #564: markup between the digit groups of a SIN
  const markedUp: Array<[string, string]> = [
    ['a <br> after a label', `SIN 046 454<br>286`],
    ['a <br> alone', `046 454<br>286`],
    ['&nbsp; between groups', `SIN 046&nbsp;454&nbsp;286`],
    ['table cells', `SIN <td>046</td><td>454</td><td>286</td>`],
    ['entities written as numbers', `SIN 046&#160;454&#xA0;286`],
    // CR-2 N1 on #564: an invisible entity or character must not glue a digit onto a SIN
    ['a soft hyphen entity gluing a digit before it', `1&shy;046 454 286`],
    ['a zero-width joiner entity gluing a digit after it', `046 454 286&zwj;7`],
    ['a zero-width non-joiner entity', `1&zwnj;046 454 286`],
    ['direction-mark entities', `1&lrm;046 454 286&rlm;7`],
    ['invisible marks written as numbers', `1&#173;046 454 286&#x200B;7`],
    ['invisible characters as they are', `1\u00ad046 454 286\u20607 \ufeff`],
  ];

  for (const [name, markup] of markedUp) {
    it(`masks a SIN split by ${name}, in the page text and in a block, and flags the page`, async () => {
      const { network } = scripted([
        answerWith(markup, [{ type: 'table', top_left_x: 0, top_left_y: 0, bottom_right_x: 800, bottom_right_y: 60, content: markup }]),
      ]);
      const { logger, lines } = quietLog();

      const text = await readPageText(clearedPage(), 'request-1', { network, logger, environment: PRICE, wait });

      const everything = JSON.stringify(text) + lines.join('');
      assert.equal(everything.replace(/[^0-9]/g, '').includes(SAMPLE_SIN), false, name);
      assert.equal(text.text.includes(SIN_TOKEN), true);
      assert.equal(text.blocks[0].text.includes(SIN_TOKEN), true);
      assert.deepEqual(text.flags, [REDACTION_LEAK_SUSPECTED]);
    });
  }

  for (const [name, lines] of LISTED_SHAPES) {
    it(`masks ${name} in the answer and flags the page (#572)`, async () => {
      const { network } = scripted([answerWith(lines.join('\n'))]);

      const text = await readPageText(clearedPage(), 'request-1', { network, logger: quietLog().logger, environment: PRICE, wait });

      assert.equal(text.text.replace(/[^0-9]/g, '').includes(SAMPLE_SIN), false, name);
      assert.deepEqual(text.flags, [REDACTION_LEAK_SUSPECTED]);
    });
  }

  for (const [name, lines] of NOT_A_SIN) {
    it(`keeps ${name} in the answer as it was, unflagged (#572)`, async () => {
      const { network } = scripted([answerWith(lines.join('\n'))]);

      const text = await readPageText(clearedPage(), 'request-1', { network, logger: quietLog().logger, environment: PRICE, wait });

      assert.equal(text.text, lines.join('\n'));
      assert.deepEqual(text.flags, []);
    });
  }

  it('stores markup as plain text and leaves a page with no SIN unflagged', async () => {
    const { network } = scripted([answerWith('Total<br>12.00 &amp; <td>Box</td><td>13</td>')]);

    const text = await readPageText(clearedPage(), 'request-1', { network, logger: quietLog().logger, environment: PRICE, wait });

    assert.equal(text.text, 'Total\n12.00 &  Box  13 ');
    assert.deepEqual(text.flags, []);
  });

  it('tries a busy or failing service three times in all, pays for the answer and keeps counting the send cut off', async () => {
    const { network, sent } = scripted([{ status: 503, body: {} }, new Error('reset'), answerWith('Total 12.00')]);
    const ledger = spendSince();

    const text = await readPageText(clearedPage(), 'request-1', { network, logger: quietLog().logger, environment: PRICE, wait });

    assert.equal(text.text, 'Total 12.00');
    assert.equal(sent.length, 3);
    assert.deepEqual(waits, [1_000, 2_000]);
    assert.equal(ledger.spent(), LIST_PAGE_USD);
    // the reset came after the page left, so it may be billed (CR-1 B1 on #694)
    assert.equal(ledger.reserved(), LIST_PAGE_USD);
  });

  // #637: a page reserves and settles at the configured price or Mistral's list price a page,
  // whichever is larger (CR-1 B1 and N1 on #718); the settle is the pages Mistral counted
  const CHEAP = { [OCR_PRICE_VARIABLE]: '0.001' };
  const DEAR = { [OCR_PRICE_VARIABLE]: '0.005' };

  it('settles a page on the pages Mistral counted, at a configured price above the list (#637)', async () => {
    const { network } = scripted([answerWith('Total 12.00')]);
    const ledger = spendSince();
    await readPageText(clearedPage(), 'request-1', { network, logger: quietLog().logger, environment: DEAR, wait });
    assert.equal(ledger.spent(), 0.005);
  });

  it('settles at Mistral’s list price a page when the configured one is lower, above the floor', async () => {
    for (const environment of [CHEAP, { [OCR_PRICE_VARIABLE]: '0.0001' }]) {
      const { network } = scripted([answerWith('Total 12.00')]);
      const ledger = spendSince();
      await readPageText(clearedPage(), 'request-1', { network, logger: quietLog().logger, environment, wait });
      assert.equal(ledger.spent(), LIST_PAGE_USD, JSON.stringify(environment));
    }
  });

  it('counts a figure above the reservation in full, up to twice it, never clipped (PM on CR-1 B1, #718)', async () => {
    const answer = answerWith('Total 12.00');
    const twoPages = { ...answer, body: { ...answer.body, usage_info: { pages_processed: 2 } } };
    const { network } = scripted([twoPages]);
    const ledger = spendSince();
    await readPageText(clearedPage(), 'request-1', { network, logger: quietLog().logger, environment: CHEAP, wait });
    assert.equal(ledger.spent(), 2 * LIST_PAGE_USD);
  });

  it('counts a page at the list price in the cap the next call meets (CR-1 B1 on #718)', async () => {
    // room for this page at the list price, but not for the next page's on top
    process.env[MONTHLY_CAP_VARIABLE] = String(LEDGER.countedUsd() + LIST_PAGE_USD + 0.001);
    const first = scripted([answerWith('Total 12.00')]);
    const options = { logger: quietLog().logger, environment: CHEAP, wait };
    await readPageText(clearedPage(), 'request-1', { ...options, network: first.network });
    const next = scripted([answerWith('Total 12.00')]);
    const nextRead = readPageText(clearedPage(), 'request-2', { ...options, network: next.network });
    await assert.rejects(nextRead, WaitingForBudgetError);
    assert.equal(next.sent.length, 0);
  });

  it('reserves a page at the larger of the configured price and the list price (CR-1 N1 on #718)', async () => {
    const SLIPPED = { [OCR_PRICE_VARIABLE]: '0.0001' };
    for (const [environment, usd] of [[CHEAP, LIST_PAGE_USD], [SLIPPED, LIST_PAGE_USD], [DEAR, 0.005]] as const) {
      // a gateway 502 keeps its reservation, so the amount reserved is left to read
      const { network } = scripted([{ status: 502, body: {} }, answerWith('Total 12.00')]);
      const ledger = spendSince();
      const reservedBefore = ledger.reserved();
      await readPageText(clearedPage(), 'request-1', { network, logger: quietLog().logger, environment, wait });
      assert.equal(Math.round((ledger.reserved() - reservedBefore) * 1e9) / 1e9, usd, JSON.stringify(environment));
    }
  });

  it('settles a huge page count at the charge, with a price under the list too (CR-1 N1 on #718)', async () => {
    const answer = answerWith('Total 12.00');
    for (const environment of [CHEAP, { [OCR_PRICE_VARIABLE]: '0.0001' }]) {
      const huge = { ...answer, body: { ...answer.body, usage_info: { pages_processed: 5_000 } } };
      const { network } = scripted([huge]);
      const ledger = spendSince();
      await readPageText(clearedPage(), 'request-1', { network, logger: quietLog().logger, environment, wait });
      assert.equal(ledger.spent(), LIST_PAGE_USD, JSON.stringify(environment));
    }
  });

  it('logs the cost the ledger counts for the page, at list or above (#732, CR-1 N1 on #728)', async () => {
    const answer = answerWith('Total 12.00');
    const counting = (pages: unknown) => ({ ...answer, body: { ...answer.body, usage_info: { pages_processed: pages } } });
    const SLIPPED = { [OCR_PRICE_VARIABLE]: '0.0001' };
    const cases = [
      [CHEAP, answer, LIST_PAGE_USD],
      [SLIPPED, answer, LIST_PAGE_USD],
      [DEAR, answer, 0.005],
      [CHEAP, counting(2), 2 * LIST_PAGE_USD],
      [CHEAP, counting(5_000), LIST_PAGE_USD],
      [CHEAP, counting(undefined), LIST_PAGE_USD],
    ] as const;
    for (const [environment, reply, usd] of cases) {
      const { network } = scripted([reply]);
      const ledger = spendSince();
      const { logger, lines } = quietLog();
      await readPageText(clearedPage(), 'request-1', { network, logger, environment, wait });
      const cost = lines.map((line) => JSON.parse(line)).find((event) => event.event === 'ocr_cost');
      const label = JSON.stringify([environment, reply.body.usage_info]);
      assert.equal(ledger.spent(), usd, label);
      assert.equal(cost.usd, usd, label);
    }
  });

  it('control: settles on the charge when the answer carries no usable usage (#637)', async () => {
    const answer = answerWith('Total 12.00');
    const unusable = [undefined, { pages_processed: 0 }, { pages_processed: -1 }, { pages_processed: '1' }];
    for (const usage of [...unusable, { pages_processed: 0.5 }]) {
      const { network } = scripted([{ ...answer, body: { ...answer.body, usage_info: usage } }]);
      const ledger = spendSince();
      await readPageText(clearedPage(), 'request-1', { network, logger: quietLog().logger, environment: CHEAP, wait });
      assert.equal(ledger.spent(), LIST_PAGE_USD, JSON.stringify(usage));
    }
  });

  it('control: settles on the charge when the usage is past twice it at a price above the list (#637)', async () => {
    const answer = answerWith('Total 12.00');
    const { network } = scripted([{ ...answer, body: { ...answer.body, usage_info: { pages_processed: 5 } } }]);
    const ledger = spendSince();
    await readPageText(clearedPage(), 'request-1', { network, logger: quietLog().logger, environment: DEAR, wait });
    assert.equal(ledger.spent(), 0.005);
  });

  it('keeps a gateway 502 or 504 reserved, may be billed, and releases a 503 (#637)', async () => {
    const { network, sent } = scripted([
      { status: 502, body: {} },
      { status: 504, body: {} },
      answerWith('Total 12.00'),
    ]);
    const ledger = spendSince();
    const reservedBefore = ledger.reserved();
    await readPageText(clearedPage(), 'request-1', { network, logger: quietLog().logger, environment: PRICE, wait });
    assert.equal(sent.length, 3);
    assert.equal(ledger.spent(), LIST_PAGE_USD);
    assert.equal(Math.round((ledger.reserved() - reservedBefore) * 1e9) / 1e9, 2 * LIST_PAGE_USD);

    const busy = scripted([{ status: 503, body: {} }, answerWith('Total 12.00')]);
    const reservedThen = ledger.reserved();
    const busyOptions = { network: busy.network, logger: quietLog().logger, environment: PRICE, wait };
    await readPageText(clearedPage(), 'request-1', busyOptions);
    assert.equal(ledger.reserved(), reservedThen);
  });

  it('says "ocr failed" after three failures, with the status and no body in the log', async () => {
    const { network, sent } = scripted([
      { status: 500, body: { echo: SAMPLE_SIN } },
      { status: 429, body: {} },
      { status: 502, body: {} },
    ]);
    const ledger = spendSince();
    const { logger, lines } = quietLog();

    await assert.rejects(
      readPageText(clearedPage(), 'request-1', { network, logger, environment: PRICE, wait }),
      (error: Error) => error instanceof OcrFailedError && error.message === 'ocr failed: status 502',
    );
    assert.equal(sent.length, 3);
    assert.equal(ledger.spent(), 0);
    assert.equal(lines.join('').includes(SAMPLE_SIN), false);
  });

  // #638: a send that hangs is cut off, never sent again, and stays counted (ruling (a), as a reset above)
  it('cuts off a hung send, sends it once, fails the page and keeps counting it', { timeout: 5_000 }, async () => {
    const signals: Array<AbortSignal | undefined> = [];
    const hung: Network = (_url, init) => {
      signals.push(init.signal);
      return new Promise(() => undefined);
    };
    const ledger = spendSince();
    const reservedBefore = ledger.reserved();
    const { logger, lines } = quietLog();

    await assert.rejects(
      readPageText(clearedPage(), 'request-1', {
        network: hung,
        logger,
        environment: PRICE,
        wait,
        requestTimeoutMs: 20,
      }),
      (error: Error) => error instanceof OcrFailedError && error.message === 'ocr failed: timed out',
    );
    assert.equal(signals.length, 1);
    assert.equal(signals[0]?.aborted, true);
    assert.deepEqual(waits, []);
    assert.equal(ledger.spent(), 0);
    assert.equal(Math.round((ledger.reserved() - reservedBefore) * 1e9) / 1e9, LIST_PAGE_USD);
    assert.match(lines.join('\n'), /"status":"timed out"/);
  });

  it('gives a send only the time the run has left, none in its last seconds', { timeout: 5_000 }, async () => {
    const at = 1_000_000;
    const signals: Array<AbortSignal | undefined> = [];
    const hung: Network = (_url, init) => {
      signals.push(init.signal);
      return new Promise(() => undefined);
    };
    const options = { network: hung, logger: quietLog().logger, environment: PRICE, wait, now: () => at };
    const ledger = spendSince();
    const reservedBefore = ledger.reserved();

    await assert.rejects(
      readPageText(clearedPage(), 'request-1', { ...options, deadlineAt: at + 4_999 }),
      (error: Error) => error instanceof OcrFailedError && error.message === 'ocr failed: no time left',
    );
    assert.equal(signals.length, 0);
    assert.equal(ledger.reserved(), reservedBefore);

    // 5.05 s left: the send is cut off then, not at the 60 s cap
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const reading = readPageText(clearedPage(), 'request-1', { ...options, deadlineAt: at + 5_050 });
      const failed = assert.rejects(reading, OcrFailedError);
      while (signals.length === 0) await new Promise((resolve) => setImmediate(resolve));
      mock.timers.tick(5_049);
      assert.equal(signals[0]?.aborted, false);
      mock.timers.tick(1);
      await failed;
      assert.equal(signals[0]?.aborted, true);
      assert.equal(signals.length, 1);
    } finally {
      mock.timers.reset();
    }
  });

  it('waits 60 s for a Mistral page and 180 s for a page through the local Claude adapter', () => {
    assert.equal(OCR_REQUEST_TIMEOUT_MS, 60_000);
    assert.equal(CLAUDE_OCR_REQUEST_TIMEOUT_MS, 180_000);
    assert.equal(ocrRequestTimeoutMs({}), 60_000);
    assert.equal(ocrRequestTimeoutMs({ [MODEL_PROVIDER_VARIABLE]: 'mistral' }), 60_000);
    assert.equal(ocrRequestTimeoutMs({ [MODEL_PROVIDER_VARIABLE]: CLAUDE_LOCAL_PROVIDER }), 180_000);
  });

  it('lets a slow Claude page run past 60 s and cuts it off at 180 s, still inside the run', { timeout: 5_000 }, async () => {
    const at = 1_000_000;
    const signals: Array<AbortSignal | undefined> = [];
    const hung: Network = (_url, init) => {
      signals.push(init.signal);
      return new Promise(() => undefined);
    };
    const environment = { ...PRICE, [MODEL_PROVIDER_VARIABLE]: CLAUDE_LOCAL_PROVIDER };
    const before = process.env[CLAUDE_ADAPTER_KEY_VARIABLE];
    process.env[CLAUDE_ADAPTER_KEY_VARIABLE] = 'synthetic-adapter-key';
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const reading = readPageText(clearedPage(), 'request-1', { network: hung, logger: quietLog().logger, environment, wait, now: () => at, deadlineAt: at + 280_000 });
      const failed = assert.rejects(reading, (error: Error) => error instanceof OcrFailedError && error.message === 'ocr failed: timed out');
      while (signals.length === 0) await new Promise((resolve) => setImmediate(resolve));
      mock.timers.tick(170_000);
      assert.equal(signals[0]?.aborted, false);
      mock.timers.tick(10_000);
      await failed;
      assert.equal(signals[0]?.aborted, true);
      assert.equal(signals.length, 1);
    } finally {
      mock.timers.reset();
      if (before === undefined) delete process.env[CLAUDE_ADAPTER_KEY_VARIABLE];
      else process.env[CLAUDE_ADAPTER_KEY_VARIABLE] = before;
    }
  });

  it('stops retrying a failing service when the run has too little time left', async () => {
    let at = 0;
    const busy = { status: 503, body: {} };
    const { network, sent } = scripted([busy, busy, busy]);
    const slowWait = async (milliseconds: number) => {
      at += milliseconds + 10_000;
    };
    await assert.rejects(
      readPageText(clearedPage(), 'request-1', {
        network,
        logger: quietLog().logger,
        environment: PRICE,
        wait: slowWait,
        now: () => at,
        deadlineAt: 14_000,
      }),
      (error: Error) => error instanceof OcrFailedError && error.message === 'ocr failed: status 503',
    );
    assert.equal(sent.length, 1);
  });

  it('does not retry an answer a retry cannot change', async () => {
    for (const answer of [{ status: 400, body: {} }, { status: 200, body: { pages: [] } }, { status: 200, body: 'not json' }]) {
      const { network, sent } = scripted([answer, answer, answer]);
      await assert.rejects(
        readPageText(clearedPage(), 'request-1', { network, logger: quietLog().logger, environment: PRICE, wait }),
        OcrFailedError,
      );
      assert.equal(sent.length, 1, JSON.stringify(answer));
    }
  });

  it('waits for budget at the cap, and without a price, sending nothing', async () => {
    process.env[MONTHLY_CAP_VARIABLE] = '0.001';
    const capped = scripted([answerWith('x')]);
    await assert.rejects(
      readPageText(clearedPage(), 'request-1', { network: capped.network, logger: quietLog().logger, environment: PRICE, wait }),
      WaitingForBudgetError,
    );
    assert.equal(capped.sent.length, 0);
    assert.deepEqual(waits, []);

    delete process.env[MONTHLY_CAP_VARIABLE];
    for (const environment of [{}, { [OCR_PRICE_VARIABLE]: '0' }, { [OCR_PRICE_VARIABLE]: 'free' }]) {
      const unpriced = scripted([answerWith('x')]);
      await assert.rejects(
        readPageText(clearedPage(), 'request-1', { network: unpriced.network, logger: quietLog().logger, environment, wait }),
        WaitingForBudgetError,
      );
      assert.equal(unpriced.sent.length, 0);
    }
  });

  it('refuses a page the redactor did not clear, sending nothing', async () => {
    const { network, sent } = scripted([answerWith('x')]);
    const page = { ...clearedPage(), dataUrl: `data:image/png;base64,${Buffer.alloc(300, 7).toString('base64')}` };
    await assert.rejects(
      readPageText(page, 'request-1', { network, logger: quietLog().logger, environment: PRICE, wait }),
      SinGateRefusedError,
    );
    assert.equal(sent.length, 0);
  });

  it('gives no box for a block outside the page or a page without its size', async () => {
    const outside = { type: 'text', top_left_x: 0, top_left_y: 0, bottom_right_x: 1700, bottom_right_y: 60, content: 'a' };
    const inside = { type: 'Weird Kind', top_left_x: 0, top_left_y: 0, bottom_right_x: 160, bottom_right_y: 60, content: 'b' };
    const { network } = scripted([answerWith('a b', [outside, inside, { content: 7 }]), answerWith('b', [inside], {})]);
    const options = { network, logger: quietLog().logger, environment: PRICE, wait };

    const measured = await readPageText(clearedPage(), 'request-1', options);
    assert.deepEqual(measured.blocks.map((block) => [block.kind, block.box === null]), [['text', true], ['text', false]]);
    const unmeasured = await readPageText(clearedPage(), 'request-1', options);
    assert.equal(unmeasured.blocks[0].box, null);
  });
});

describe('finding where a value shows on the page', () => {
  const page = clearedPage([
    word('Box', 'l1', 0.1),
    word('13', 'l1', 0.2),
    word('1,234', 'l2', 0.3, 0.5),
    word('.56', 'l2', 0.4, 0.5),
    word(SIN_TOKEN, 'l3', 0.1, 0.7),
  ]);
  const blocks = [{ kind: 'text', text: 'Other income 98.10', box: { boxX: 0.1, boxY: 0.8, boxWidth: 0.5, boxHeight: 0.05 } }];

  it('uses the reader’s words on one line, joined', () => {
    const located = locateValue('1234.56', page, blocks);
    assert.equal(located.source, 'words');
    assert.deepEqual(located.box, { boxX: 0.3, boxY: 0.5, boxWidth: 0.2, boxHeight: 0.125 });
  });

  it('falls back to the Mistral block, then to no box', () => {
    assert.equal(locateValue('98.10', page, blocks).source, 'block');
    assert.deepEqual(locateValue('77.00', page, blocks), { box: null, source: NO_BOX });
  });

  it('never joins words across lines, and never locates a masked SIN', () => {
    assert.equal(locateValue('131,234', page, []).source, NO_BOX);
    assert.equal(locateValue(SIN_TOKEN, page, []).source, NO_BOX);
  });
});
