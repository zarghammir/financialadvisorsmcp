import { callOutside, type GateLogger, gateRequest, type SendOptions, type ShownPage, type ShownWord } from '../sin-gate/gate.ts';
import { RequestTimedOutError, SinGateRefusedError } from '../sin-gate/errors.ts';
import { sendTimeoutMs } from '../sin-gate/send-time.ts';
import { MISTRAL_OCR, modelDestinationId } from '../sin-gate/destinations.ts';
import { maskSins, SIN_TOKEN } from '../sin-gate/sin-rule.ts';
import { WaitingForBudgetError } from '../sin-gate/spend.ts';
import { plainText } from '../sin-gate/plain-text.ts';
import { maskedPictures, refusalCode, type RefusalCause } from '../sin-gate/refusal-reason.ts';
import { listChargeUsd, ocrUsdPerPage, settledUsd, usageCostUsd, type UsagePrices } from '../sin-gate/usage-cost.ts';
import { maskAsPageWords, maskCombs } from '../sin-gate/views.ts';
import { readOcrUsdPerPage } from './ocr-price.ts';

// One cleared page to Mistral OCR (#520, ADR 0002). The page went out redacted, so a SIN in
// Mistral's answer means the redaction missed it in the pixels: the text is masked and the page
// is flagged for the advisor, never trusted.

export const OCR_PATH = '/v1/ocr';
// the dated pin, when the owner makes it, is the one line in sin-gate/destinations.ts (MISTRAL_OCR)
export const OCR_MODEL = MISTRAL_OCR.model;
export const REDACTION_LEAK_SUSPECTED = 'redaction_leak_suspected';
export const NO_BOX = 'no_box';

const ATTEMPTS = 3;
// one page's OCR normally answers in seconds; a send still open after this is cut off (#638)
export const OCR_REQUEST_TIMEOUT_MS = 60_000;
// A page through the local Claude adapter can wait for one of its slots, then run up to its own 170 s
// (packages/wealflow-local-adapter/claude-run.ts); this stays above that, so a slow page still lands.
export const CLAUDE_OCR_REQUEST_TIMEOUT_MS = 180_000;

export const ocrRequestTimeoutMs = (environment: Record<string, string | undefined>): number =>
  modelDestinationId(environment) === 'claude' ? CLAUDE_OCR_REQUEST_TIMEOUT_MS : OCR_REQUEST_TIMEOUT_MS;
const RETRY_WAIT_MS = [1_000, 2_000];
const BLOCK_KIND = /^[a-z_]{1,20}$/;

export class OcrFailedError extends Error {
  readonly code = 'OCR_FAILED';

  constructor(reason: string) {
    super(`ocr failed: ${reason}`);
  }
}

export type BoxFraction = { boxX: number; boxY: number; boxWidth: number; boxHeight: number };

export type OcrBlock = { kind: string; text: string; box: BoxFraction | null };

export type PageText = {
  pageNumber: number;
  text: string;
  blocks: OcrBlock[];
  flags: string[];
  pagesBilled: number;
  // #977: what each masked run of the answer looked like, by code and shape; never a value
  refusalCauses?: RefusalCause[];
};

export type ReadPageTextOptions = SendOptions & {
  logger?: GateLogger;
  environment?: Record<string, string | undefined>;
  wait?: (milliseconds: number) => Promise<void>;
  // when the run must stop (#638): no send outlives it
  deadlineAt?: number;
  now?: () => number;
  requestTimeoutMs?: number;
};

class NoTimeLeft extends Error {}

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0;

type Masker = { runs: number; causes: RefusalCause[] };

// Mistral answers in markdown with HTML inside tables, so the text is made plain first and stored
// plain (CR-2 B1 on #564), then read as a page's words are (#572).
// `view`: which part of the answer this is ("text", or a block's kind), for the refusal's code (#977)
const maskAnswerText = (text: string, masker: Masker, view: string): string => {
  const plain = plainText(text);
  const sins = maskSins(plain);
  const combs = maskCombs(sins.text);
  const shapes = maskAsPageWords(combs.text);
  const found = sins.maskedCount + combs.maskedCount + shapes.maskedCount;
  // decoding "&#0 4 6 …" eats a digit the answer printed: the answer as printed flags the page too (#744)
  const printed = found > 0 ? undefined : maskAsPageWords(text);
  masker.runs += printed?.maskedCount ?? found;
  const steps: [string, string, string, number][] = [
    ['three_groups', plain, sins.text, sins.maskedCount],
    ['comb', sins.text, combs.text, combs.maskedCount],
    ['lines_joined', combs.text, shapes.text, shapes.maskedCount],
    ['as_printed', text, printed?.text ?? text, printed?.maskedCount ?? 0],
  ];
  for (const [rule, before, after, count] of steps) {
    if (count === 0) continue;
    const pictures = maskedPictures(before, after);
    const code = refusalCode(`${rule} in ${view}`);
    masker.causes.push(...(pictures.length > 0 ? pictures : ['']).map((shape) => ({ code, shape })));
  }
  return shapes.text;
};

// Mistral writes block corners in the pixels of the page it measured, its `dimensions`.
const blockBox = (block: Record<string, unknown>, width: number, height: number): BoxFraction | null => {
  const corners = [block.top_left_x, block.top_left_y, block.bottom_right_x, block.bottom_right_y];
  if (!corners.every((corner) => typeof corner === 'number' && Number.isFinite(corner))) return null;
  const [left, top, right, bottom] = corners as number[];
  const box = { boxX: left / width, boxY: top / height, boxWidth: (right - left) / width, boxHeight: (bottom - top) / height };
  const inside =
    box.boxX >= 0 && box.boxY >= 0 && box.boxWidth > 0 && box.boxHeight > 0 &&
    box.boxX + box.boxWidth <= 1 && box.boxY + box.boxHeight <= 1;
  return inside ? box : null;
};

const parseAnswer = (body: string, pageNumber: number, masker: Masker): Omit<PageText, 'flags'> => {
  let answer: Record<string, unknown>;
  try {
    answer = asRecord(JSON.parse(body));
  } catch {
    throw new OcrFailedError('an answer that is not JSON');
  }
  const pages = answer.pages;
  if (!Array.isArray(pages) || pages.length !== 1) throw new OcrFailedError('an answer without one page');
  const page = asRecord(pages[0]);
  if (typeof page.markdown !== 'string') throw new OcrFailedError('a page without text');
  const dimensions = asRecord(page.dimensions);
  const width = dimensions.width;
  const height = dimensions.height;
  const measured = typeof width === 'number' && width > 0 && typeof height === 'number' && height > 0;
  const blocks = (Array.isArray(page.blocks) ? page.blocks : []).flatMap((item): OcrBlock[] => {
    const block = asRecord(item);
    if (typeof block.content !== 'string') return [];
    const kind = typeof block.type === 'string' && BLOCK_KIND.test(block.type) ? block.type : 'text';
    return [
      {
        kind,
        text: maskAnswerText(block.content, masker, `${kind} block`),
        box: measured ? blockBox(block, width, height) : null,
      },
    ];
  });
  const billed = asRecord(answer.usage_info).pages_processed;
  return {
    pageNumber,
    text: maskAnswerText(page.markdown, masker, 'page text'),
    blocks,
    pagesBilled: isCount(billed) ? billed : 1,
  };
};

const retryable = (status: number): boolean => status === 429 || status >= 500;

const defaultWait = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

// A refusal (a SIN, a page not cleared) and the budget are never retried: a retry cannot change them.
const sendOnce = async (
  page: ShownPage,
  requestId: string,
  usdPerPage: number,
  options: ReadPageTextOptions,
): Promise<{ status: number; body: string } | Error> => {
  const gated = gateRequest(
    {
      requestId,
      destination: modelDestinationId(options.environment),
      path: OCR_PATH,
      body: {
        model: OCR_MODEL,
        document: { type: 'image_url', image_url: page.dataUrl },
        include_blocks: true,
        include_image_base64: false,
      },
      // reserved at the price it settles at, never under Mistral's list price (CR-1 N1 on #718)
      estimateUsd: ocrUsdPerPage(usdPerPage),
      prices: { kind: 'pages', usdPerPage },
    },
    options.logger,
  );
  try {
    const response = await callOutside(gated, options);
    return { status: response.status, body: await response.text() };
  } catch (error) {
    if (error instanceof SinGateRefusedError || error instanceof WaitingForBudgetError) throw error;
    return error instanceof Error ? error : new Error('a failed call');
  }
};

export const readPageText = async (
  page: ShownPage,
  requestId: string,
  options: ReadPageTextOptions = {},
): Promise<PageText> => {
  const {
    logger = console,
    environment = process.env,
    wait = defaultWait,
    now = Date.now,
    deadlineAt,
    requestTimeoutMs = ocrRequestTimeoutMs(environment),
  } = options;
  const usdPerPage = readOcrUsdPerPage(environment);
  let attempts = 0;
  let outcome: { status: number; body: string } | Error = new NoTimeLeft();
  while (attempts < ATTEMPTS) {
    if (attempts > 0) await wait(RETRY_WAIT_MS[attempts - 1]);
    const timeoutMs = sendTimeoutMs(requestTimeoutMs, deadlineAt, now());
    if (timeoutMs === undefined) break;
    attempts += 1;
    outcome = await sendOnce(page, requestId, usdPerPage, { ...options, logger, timeoutMs });
    // a send cut off may have been billed: never sent again (#638)
    if (outcome instanceof RequestTimedOutError) break;
    if (!(outcome instanceof Error) && !retryable(outcome.status)) break;
  }
  if (outcome instanceof Error || outcome.status < 200 || outcome.status >= 300) {
    // the status alone: an error body can echo the request
    const status =
      outcome instanceof RequestTimedOutError
        ? 'timed out'
        : outcome instanceof NoTimeLeft
          ? 'no time left'
          : outcome instanceof Error
            ? 'no answer'
            : `status ${outcome.status}`;
    logger.info(JSON.stringify({ event: 'ocr_page_failed', requestId, pageNumber: page.pageNumber, attempts, status }));
    throw new OcrFailedError(status);
  }
  const masker: Masker = { runs: 0, causes: [] };
  const parsed = parseAnswer(outcome.body, page.pageNumber, masker);
  const flags = masker.runs > 0 ? [REDACTION_LEAK_SUSPECTED] : [];
  logger.info(
    JSON.stringify({
      event: 'ocr_page_done',
      requestId,
      pageNumber: page.pageNumber,
      attempts,
      blocks: parsed.blocks.length,
      boxedBlocks: parsed.blocks.filter((block) => block.box !== null).length,
      textRunsMasked: masker.runs,
      flags,
    }),
  );
  // The figure the ledger counts for this call, by the transport's own helpers: a page at list price
  // or above, settled on the pages Mistral counted (#732, CR-1 N1 on #728). The OCR floor is under
  // the list price a page, so the list charge is the transport's charge.
  const prices: UsagePrices = { kind: 'pages', usdPerPage };
  const counted = settledUsd(listChargeUsd(OCR_PATH, undefined, prices), usageCostUsd(OCR_PATH, outcome.body, prices));
  logger.info(
    JSON.stringify({
      event: 'ocr_cost',
      requestId,
      pageNumber: page.pageNumber,
      pagesBilled: parsed.pagesBilled,
      usd: counted.usd,
    }),
  );
  return { ...parsed, flags, ...(masker.causes.length > 0 ? { refusalCauses: masker.causes } : {}) };
};

const squeeze = (text: string): string => text.toLowerCase().replace(/[\s,]/g, '');

const wordsBox = (words: readonly ShownWord[]): BoxFraction => {
  const left = Math.min(...words.map((word) => word.boxX));
  const top = Math.min(...words.map((word) => word.boxY));
  const right = Math.max(...words.map((word) => word.boxX + word.boxWidth));
  const bottom = Math.max(...words.map((word) => word.boxY + word.boxHeight));
  return { boxX: left, boxY: top, boxWidth: right - left, boxHeight: bottom - top };
};

export type Located = { box: BoxFraction; source: 'words' | 'block' } | { box: null; source: typeof NO_BOX };

// Where a value shows: the reader's words on one line first (tight), else the Mistral block
// holding it (loose), else nowhere. A masked SIN is never located.
export const locateValue = (value: string, page: ShownPage, blocks: readonly OcrBlock[]): Located => {
  const target = squeeze(value);
  if (target === '' || value.includes(SIN_TOKEN)) return { box: null, source: NO_BOX };
  const { words } = page;
  for (let start = 0; start < words.length; start += 1) {
    let joined = '';
    for (let end = start; end < words.length && words[end].line === words[start].line; end += 1) {
      joined += squeeze(words[end].text);
      if (joined === target) return { box: wordsBox(words.slice(start, end + 1)), source: 'words' };
      if (!target.startsWith(joined)) break;
    }
  }
  const block = blocks.find((candidate) => candidate.box !== null && squeeze(candidate.text).includes(target));
  return block?.box ? { box: block.box, source: 'block' } : { box: null, source: NO_BOX };
};
