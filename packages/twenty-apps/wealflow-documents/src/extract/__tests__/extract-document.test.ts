import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { checkFactOwner } from '../../fact-owner/fact-owner.ts';
import { type PageWordsFile } from '../../pipeline/read-document.ts';
import { type Network } from '../../sin-gate/gate.ts';
import { fakeSpendClient } from '../../sin-gate/fake-spend-client.ts';
import { loadRecording, replayNetwork } from '../../sin-gate/replay.ts';
import { createSpendLedger, MONTHLY_CAP_VARIABLE, SPEND } from '../../sin-gate/spend.ts';
import { CHAT_PATH, callModel, modelBody } from '../call-model.ts';
import { SinGateRefusedError } from '../../sin-gate/errors.ts';
import { estimateTokens } from '../../sin-gate/usage-cost.ts';
// import { CENTS_MISSING_HOLD, otherYearHold, TWO_RETURNS_HOLD } from '../check-facts.ts';
import { BLANK_LINE_SENTENCE, CENTS_MISSING_HOLD, otherYearHold, TWO_RETURNS_HOLD } from '../check-facts.ts';
import { EXTRACT_MAX_INPUT_TOKENS_VARIABLE, EXTRACT_MODEL_VARIABLE, EXTRACT_PRICE_IN_VARIABLE, EXTRACT_PRICE_OUT_VARIABLE } from '../extract-config.ts';
import {
  AI_MISSING_HOLD,
  MISMATCH_DROP_HOLD,
  NOT_FOUND_HOLD,
  SIN_DROP_HOLD,
  singleDropHold,
  UNREADABLE_DROP_HOLD,
  type ClaimedDocument,
  EXTRACT_SENTENCES,
  extractDocument,
  PAGE_NOT_READ,
  pageNotReadHold,
  pageRefusedHold,
  sinRefusedHold,
  type ExtractDocumentDependencies,
  type FactRow,
  type FinishFields,
  pageGroups,
  checkedBlankProofs,
} from '../extract-document.ts';
import { NO_TAX_YEAR_HOLD } from '../noa-rules.ts';
import { MISSING_LINE_HOLD, NOA_ROW_BOOK, UNKNOWN_LABEL_HOLD } from '../noa-rows.ts';
import { DATE_FROM_PAGE_HOLD, EXTRACTABLE_FAMILIES, identificationPages, SCHEMA_PACK, SCHEMA_PACK_VERSION } from '../schema-pack.ts';
import { COLUMNS_NOT_TRUSTED, CONFLICT, NOT_AN_ANSWER, PRINTED_NOT_READ, ROW_HOLDS, SUMMARY_ONLY, YEAR_END, YEAR_END_HOLDS } from '../t2-rows.ts';
import { SYNTHETIC_NOA_ANSWER, SYNTHETIC_NOA_EXPECTED, SYNTHETIC_NOA_PAGES } from './synthetic-noa.ts';
import { documentBlock, documentWords, type PageWords, wordsShowSin } from '../document-words.ts';
import { NO_PARTY_FIELD, NO_PARTY_HOLD, schedulePages } from '../t2-schedule-50.ts';
import {
  storedBottomFirst,
  SYNTHETIC_T2_EXPECTED,
  SYNTHETIC_T2_PAGES,
  SYNTHETIC_T2_ROW_EXPECTED,
  T2_WITHOUT_SCHEDULE_50,
  flowLine,
  type PlacedLine,
  placedPage,
  t2Page,
} from './synthetic-t2.ts';
import { pageWordsBytes, SYNTHETIC_T1_ANSWER, SYNTHETIC_T1_EXPECTED, SYNTHETIC_T1_PAGES } from './synthetic-t1.ts';
import { T1_PAGE_SOURCE } from '../t1-pages.ts';
// import { LINE_NOT_READ_HOLD, NOT_CONFIRMED, T1_ROW_HOLDS } from '../t1-rows.ts';
// import { LINE_NOT_READ_HOLD, NOT_CONFIRMED, T1_BLANK_PROOF, T1_ROW_HOLDS } from '../t1-rows.ts';
// import { LINE_NOT_READ_HOLD, NOT_CONFIRMED, T1_BLANK_PROOF, T1_PRINTED_CHOICE, T1_ROW_HOLDS } from '../t1-rows.ts';
import { AI_READ_TOO_HOLD, LINE_NOT_READ_HOLD, NOT_CONFIRMED, T1_BLANK_PROOF, T1_PRINTED_CHOICE, T1_ROW_HOLDS } from '../t1-rows.ts';
// import { paneRows } from '../../review/line-rows.ts';
import { isSettledBlank, paneRows } from '../../review/line-rows.ts';
import { READ_BY_RULES, RULES_HOLDS } from '../compare-t1-lines.ts';
import { NOA_ROWS_VARIABLE, T1_LINES_VARIABLE } from '../extract-config.ts';
import { isHeld } from '../../review/held-facts.ts';
import { amountsNotReadHold } from '../printed-amounts.ts';
import { movedValueYear } from '../../fact-year/fact-year.ts';
import { ALL_FIELDS_STEP_FAMILIES, createTwentyExtractDependencies, skippedFieldInventory } from '../twenty-extract-document.ts';

process.env.MISTRAL_API_KEY = 'synthetic-test-key';

const LEDGER = fakeSpendClient();
mock.method(SPEND, 'reserve', createSpendLedger({ makeClient: () => LEDGER.client }).reserve);

const ENVIRONMENT = {
  [EXTRACT_MODEL_VARIABLE]: 'mistral-small-latest',
  [EXTRACT_PRICE_IN_VARIABLE]: '0.1',
  [EXTRACT_PRICE_OUT_VARIABLE]: '0.3',
};

const PERSON_ID = 'person-synthetic-1';
const COMPANY_ID = 'company-synthetic-1';

// An in-memory document and its facts, with the claim and finish filters Twenty applies.
const harness = ({
  network = replayNetwork([loadRecording('mistral', CHAT_PATH, 'synthetic-t1')]) as Network,
  environment = ENVIRONMENT as Record<string, string | undefined>,
  documentFamily = 'T1',
  pages = SYNTHETIC_T1_PAGES,
  existingFacts = 0,
  companyId = null,
  ocrFailedPages,
  refusedPages,
  refusedPageReasons,
}: {
  network?: Network;
  environment?: Record<string, string | undefined>;
  documentFamily?: string;
  pages?: typeof SYNTHETIC_T1_PAGES;
  existingFacts?: number;
  companyId?: string | null;
  ocrFailedPages?: string[];
  refusedPages?: string[];
  refusedPageReasons?: string[];
} = {}) => {
  const document = {
    status: 'PROCESSING',
    pagesReadAt: '2026-11-11T12:00:05.000Z' as string | null,
    documentFamily,
    extractionRunId: null as string | null,
    failureReason: null as string | null,
    schemaPackVersion: '',
  };
  const facts: FactRow[] = Array.from({ length: existingFacts }, () => ({}) as FactRow);
  const finishes: FinishFields[] = [];
  const lines: string[] = [];
  const modelCalls: number[] = [];
  const blocks: string[] = [];
  const holds = (runId: string) => document.status === 'PROCESSING' && document.extractionRunId === runId;
  const dependencies: ExtractDocumentDependencies = {
    claimDocument: async (_id, runId) => {
      await Promise.resolve();
      const free = document.extractionRunId === null || document.extractionRunId === '';
      if (document.status !== 'PROCESSING' || document.pagesReadAt === null || !EXTRACTABLE_FAMILIES.includes(document.documentFamily) || !free) return false;
      document.extractionRunId = runId;
      return true;
    },
    readClaimedDocument: async (_id, runId): Promise<ClaimedDocument | undefined> =>
      holds(runId)
        ? {
            documentFamily: document.documentFamily,
            personId: PERSON_ID,
            companyId,
            pageWords: pages.map((page) => ({ label: `page-${String(page.pageNumber).padStart(4, '0')}-words.json`, url: `/file/words-${page.pageNumber}` })).reverse(),
            ...(ocrFailedPages === undefined ? {} : { ocrFailedPages }),
            ...(refusedPages === undefined ? {} : { refusedPages }),
            ...(refusedPageReasons === undefined ? {} : { refusedPageReasons }),
          }
        : undefined,
    releaseClaim: async (_id, runId) => {
      if (holds(runId)) document.extractionRunId = null;
    },
    readWordsFile: async (file) => {
      const page = pages.find((candidate) => file.url === `/file/words-${candidate.pageNumber}`);
      if (page === undefined) throw new Error('no such file');
      return pageWordsBytes(page);
    },
    countFacts: async () => facts.length,
    createFacts: async (rows) => {
      facts.push(...rows);
    },
    finishDocument: async (_id, runId, fields) => {
      if (!holds(runId)) return false;
      finishes.push(fields);
      Object.assign(document, fields);
      return true;
    },
    callModel: (request) => {
      modelCalls.push(1);
      blocks.push(request.documentBlock);
      return callModel(request, { network, logger: { info: (line) => lines.push(line) }, wait: async () => undefined });
    },
    environment,
    logger: { info: (line) => lines.push(line) },
  };
  return { document, facts, finishes, lines, modelCalls, blocks, dependencies };
};

// a T1 whose joined words still show a SIN
const LEAKY_T1 = [
  SYNTHETIC_T1_PAGES[0],
  { ...SYNTHETIC_T1_PAGES[1], words: [{ ...SYNTHETIC_T1_PAGES[1].words[0], text: '046' }, { ...SYNTHETIC_T1_PAGES[1].words[1], text: '454' }, { ...SYNTHETIC_T1_PAGES[1].words[2], text: '286' }] },
];

describe('reading a T1’s values', () => {
  let savedCap: string | undefined;

  beforeEach(() => {
    savedCap = process.env[MONTHLY_CAP_VARIABLE];
    delete process.env[MONTHLY_CAP_VARIABLE];
  });

  afterEach(() => {
    if (savedCap === undefined) delete process.env[MONTHLY_CAP_VARIABLE];
    else process.env[MONTHLY_CAP_VARIABLE] = savedCap;
  });

  // #870: nothing random in what is sent, so a second read of the same pages asks the same question
  it('sends the same request on every read of the same document', async () => {
    const first = harness();
    const second = harness();
    await extractDocument('document-1', 'extract-runone', first.dependencies);
    await extractDocument('document-1', 'extract-runtwo', second.dependencies);
    assert.equal(first.blocks.length, 1);
    assert.deepEqual(second.blocks, first.blocks);
    assert.match(first.blocks[0], /^<document-([a-z]{12})>\n[\s\S]*\n<\/document-\1>$/);
  });

  it('turns the synthetic T1 into Pending facts on the holder, then marks it READY', async () => {
    const { document, facts, dependencies } = harness();

    const outcome = await extractDocument('document-1', 'extract-runone', dependencies);

    assert.equal(outcome, 'ready');
    assert.deepEqual(
      facts.map(({ fieldName, extractedValue, pageNumber }) => ({ fieldName, extractedValue, pageNumber })),
      SYNTHETIC_T1_EXPECTED,
    );
    for (const fact of facts) {
      assert.equal(fact.status, 'PENDING');
      assert.equal(fact.extractedDocumentId, 'document-1');
      assert.equal(fact.subject, 'HOLDER');
      assert.equal(fact.personId, PERSON_ID);
      assert.equal(fact.companyId, null);
      assert.equal(fact.schemaPackVersion, SCHEMA_PACK_VERSION);
      assert.equal(checkFactOwner(fact), undefined);
      // a Pending tax year is not approved, so every value waits for it (fileFactYears)
      assert.equal(fact.valueYear, null);
      assert.equal(fact.valueYearBasis, 'DOCUMENT');
      assert.ok(fact.boxWidth > 0 && fact.boxHeight > 0);
    }
    assert.equal(document.status, 'READY');
    assert.equal(document.schemaPackVersion, SCHEMA_PACK_VERSION);
    assert.equal(document.failureReason, null);
  });

  it('reads once under a repeated event: one claim, one call, no second set of facts', async () => {
    const { facts, modelCalls, dependencies } = harness();

    const outcomes = await Promise.all([
      extractDocument('document-1', 'extract-runone', dependencies),
      extractDocument('document-1', 'extract-runtwo', dependencies),
    ]);

    assert.deepEqual([...outcomes].sort(), ['not_claimed', 'ready']);
    assert.equal(modelCalls.length, 1);
    assert.equal(facts.length, SYNTHETIC_T1_EXPECTED.length);
    assert.equal(await extractDocument('document-1', 'extract-runthree', dependencies), 'not_claimed');
    assert.equal(facts.length, SYNTHETIC_T1_EXPECTED.length);
  });

  it('writes no second set when facts are already there, and calls nothing', async () => {
    const { facts, modelCalls, document, dependencies } = harness({ existingFacts: 3 });
    assert.equal(await extractDocument('document-1', 'extract-runone', dependencies), 'already_read');
    assert.equal(facts.length, 3);
    assert.equal(modelCalls.length, 0);
    assert.equal(document.status, 'READY');
  });

  // CR-1 N3 on #644: the count right before the write is what stops a second set when facts
  // landed while the model was answering; the count before the call can't see them.
  it('writes no second set when facts land during the call, after one paid call', async () => {
    const { facts, modelCalls, document, dependencies } = harness();
    const answer = dependencies.callModel;
    dependencies.callModel = async (request) => {
      const reply = await answer(request);
      facts.push({} as FactRow);
      return reply;
    };
    assert.equal(await extractDocument('document-1', 'extract-runone', dependencies), 'already_read');
    assert.equal(modelCalls.length, 1);
    assert.equal(facts.length, 1);
    assert.equal(document.status, 'READY');
  });

  it('does nothing until a model is set, and leaves the document unclaimed', async () => {
    const { document, modelCalls, dependencies } = harness({ environment: {} });
    assert.equal(await extractDocument('document-1', 'extract-runone', dependencies), 'not_configured');
    assert.equal(document.extractionRunId, null);
    assert.equal(document.status, 'PROCESSING');
    assert.equal(modelCalls.length, 0);
  });

  it('claims nothing for a family with no schema yet', async () => {
    const { document, dependencies } = harness({ documentFamily: 'UNKNOWN' });
    assert.equal(await extractDocument('document-1', 'extract-runone', dependencies), 'not_claimed');
    assert.equal(document.status, 'PROCESSING');
  });

  // #643 item 4: the gate's model list stays in code. A model set off it fails with its own plain
  // sentence before anything is reserved or sent, not as a SIN refusal.
  for (const model of ['mistral-medium-latest', 'mistral-small-2603']) {
    it(`fails plainly before any spend when the model is ${model}, which the gate does not allow`, async (context) => {
      const realFetch = context.mock.method(globalThis, 'fetch', async () => {
        throw new Error('no test reaches a real network address');
      });
      let sent = 0;
      const network: Network = async () => {
        sent += 1;
        return { status: 500, text: async () => '{}' };
      };
      const entries = LEDGER.entries.length;
      const { document, lines, modelCalls, facts, dependencies } = harness({
        network,
        environment: { ...ENVIRONMENT, [EXTRACT_MODEL_VARIABLE]: model },
      });

      assert.equal(await extractDocument('document-1', 'extract-runone', dependencies), 'failed');

      assert.equal(document.status, 'FAILED');
      // a literal: the red-first control takes the check out, and the gate's SIN sentence shows instead
      assert.equal(
        document.failureReason,
        'No values were read because the AI model set in WealFlow’s settings isn’t one the app allows. Change it back to the standard model and upload the document again.',
      );
      assert.equal(modelCalls.length, 0);
      assert.equal(sent, 0);
      assert.equal(realFetch.mock.callCount(), 0);
      assert.equal(LEDGER.entries.length, entries);
      assert.equal(facts.length, 0);
      const summary = JSON.parse(lines[lines.length - 1]);
      assert.deepEqual({ outcome: summary.outcome, reason: summary.reason }, { outcome: 'failed', reason: 'modelNotAllowed' });
      assert.ok(!lines.join('').includes(model), 'the model name stays out of the log');
    });
  }

  it('waits for budget at the cap or with no price, and lets the claim go', async () => {
    process.env[MONTHLY_CAP_VARIABLE] = '0.0001';
    let sent = 0;
    const network: Network = async () => {
      sent += 1;
      return { status: 500, text: async () => '{}' };
    };
    const capped = harness({ network });
    assert.equal(await extractDocument('document-1', 'extract-runone', capped.dependencies), 'waiting_for_budget');
    assert.equal(capped.document.status, 'WAITING_FOR_BUDGET');
    assert.equal(capped.document.extractionRunId, null);
    assert.equal(sent, 0);
    assert.equal(capped.facts.length, 0);

    delete process.env[MONTHLY_CAP_VARIABLE];
    const unpriced = harness({ network, environment: { [EXTRACT_MODEL_VARIABLE]: 'mistral-small-latest' } });
    assert.equal(await extractDocument('document-1', 'extract-runone', unpriced.dependencies), 'waiting_for_budget');
    assert.equal(sent, 0);
  });

  it('fails with a plain reason when the joined words still show a SIN, sending nothing', async () => {
    let sent = 0;
    const network: Network = async () => {
      sent += 1;
      return { status: 500, text: async () => '{}' };
    };
    const { document, facts, dependencies } = harness({ network, pages: LEAKY_T1 });
    assert.equal(await extractDocument('document-1', 'extract-runone', dependencies), 'failed');
    assert.equal(document.status, 'FAILED');
    assert.equal(document.failureReason, EXTRACT_SENTENCES.sinShown);
    assert.equal(sent, 0);
    assert.equal(facts.length, 0);
  });

  it('fails with a plain reason after one retry of an answer that is not the format', async () => {
    const bad = { status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: '{}' }, finish_reason: 'stop' }] }) };
    let sent = 0;
    const network: Network = async () => {
      sent += 1;
      return bad;
    };
    const { document, facts, dependencies } = harness({ network });
    assert.equal(await extractDocument('document-1', 'extract-runone', dependencies), 'failed');
    assert.equal(sent, 2);
    assert.equal(document.failureReason, EXTRACT_SENTENCES.invalidOutput);
    assert.equal(facts.length, 0);
  });

  // #826 (PM): a run Mistral turned away keeps which answer it got; never its body or a header
  it('keeps how many sends a failed call made and the last answer’s status, never its body', async () => {
    const network: Network = async () => ({ status: 503, text: async () => JSON.stringify({ message: 'echoed request' }) });
    const { dependencies, lines } = harness({ network });
    const stored: string[] = [];
    dependencies.storeReadingSummary = async (_documentId, _runId, summary) => {
      stored.push(summary);
    };
    assert.equal(await extractDocument('document-1', 'extract-runone', dependencies), 'failed');
    const kept = JSON.parse(stored[0]);
    assert.deepEqual([kept.reason, kept.sends, kept.lastSendFailed], ['noAnswer', 3, { statusClass: '5xx', status: 503 }]);
    assert.equal(stored[0].includes('echoed'), false);
    assert.deepEqual(JSON.parse(lines[lines.length - 1]).lastSendFailed, { statusClass: '5xx', status: 503 });
  });

  // CR-2 N1 on #828: a run with no time left before its first send still says so
  it('keeps no time left, and no sends, when the run ends before its first send', async () => {
    const { dependencies } = harness();
    const stored: string[] = [];
    dependencies.storeReadingSummary = async (_documentId, _runId, summary) => {
      stored.push(summary);
    };
    dependencies.callModel = (request) => callModel(request, { network: async () => assert.fail('sent'), deadlineAt: 0, wait: async () => undefined });
    assert.equal(await extractDocument('document-1', 'extract-runone', dependencies), 'failed');
    const kept = JSON.parse(stored[0]);
    assert.deepEqual([kept.reason, kept.sends, kept.lastSendFailed], ['noAnswer', 0, { statusClass: 'none', reason: 'no_time_left' }]);
  });

  // #843: the Reading summary counts every printed amount; each page with one missed is held
  it('counts every amount printed on a T1, and holds the document once when one is missed', async () => {
    const { dependencies, facts } = harness();
    const stored: string[] = [];
    dependencies.storeReadingSummary = async (_documentId, _runId, summary) => {
      stored.push(summary);
    };
    assert.equal(await extractDocument('document-1', 'extract-runone', dependencies), 'ready');
    const counted = JSON.parse(stored[0]).printedAmounts;
    const notValues = Object.values(counted.notValues as Record<string, number>).reduce((sum, one) => sum + one, 0);
    assert.equal(counted.read + counted.toCheck + counted.otherYear + counted.formText + counted.missed + counted.scratch + counted.offReturn + notValues, counted.printed);
    assert.ok(counted.read > 0);
    const notes = facts.filter((fact) => fact.fieldName === 't1.amounts_not_read');
    // one note for the document, and only when an amount is missed or is scratch math (#885)
    assert.equal(notes.length, counted.missed + counted.scratch > 0 ? 1 : 0);
    assert.ok(notes.every((note) => note.extractedValue === '' && note.status === 'PENDING' && note.holdReason !== null));
    assert.equal(counted.line, '16 amounts printed: 8 read, 0 for you to check, 0 for another year, 8 not values, 0 in the form’s own text, 0 missed on numbered lines, 0 scratch math not read, 0 off the return’s pages');
  });

  // #847 (the product ruling): a missed amount holds a T1 only on the CRA return's own pages
  it('holds a T1 for an amount missed on a page printing its CRA form number, and counts one on another page apart', async () => {
    const answer = { ...SYNTHETIC_T1_ANSWER, lines: SYNTHETIC_T1_ANSWER.lines.filter((one) => one.line_code !== '12100') };
    const network: Network = async () => ({
      status: 200,
      text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) }, finish_reason: 'stop' }] }),
    });
    const [first, second] = SYNTHETIC_T1_PAGES;
    const last = second.words[second.words.length - 1];
    const footer = ['5010-R', 'E', '(24)'].map((text, at) => ({ ...last, text, line: 'l8', boxX: 0.05 + at * 0.1, boxY: last.boxY + 0.05 }));
    const footed = [first, { ...second, words: [...second.words, ...footer] }];
    for (const [pages, missed, offReturn] of [
      [footed, 1, 0],
      [SYNTHETIC_T1_PAGES, 0, 1],
    ] as const) {
      const { dependencies, facts } = harness({ network, pages: [...pages] });
      const stored: string[] = [];
      dependencies.storeReadingSummary = async (_documentId, _runId, summary) => {
        stored.push(summary);
      };
      assert.equal(await extractDocument('document-1', 'extract-runone', dependencies), 'ready');
      const counted = JSON.parse(stored[0]).printedAmounts;
      assert.deepEqual([counted.missed, counted.offReturn], [missed, offReturn]);
      assert.deepEqual(
        facts.filter((fact) => fact.fieldName === 't1.amounts_not_read').map((fact) => fact.holdReason),
        missed === 1 ? [amountsNotReadHold([2], 1)] : [],
      );
    }
  });

  // #936: a page the reading left out is named in one held note, so the document never looks whole
  describe('a page that could not be read', () => {
    const read = async (lists: { ocrFailedPages?: string[]; refusedPages?: string[]; refusedPageReasons?: string[] }) => {
      const { dependencies, facts, lines } = harness(lists);
      const stored: string[] = [];
      dependencies.storeReadingSummary = async (_documentId, _runId, summary) => {
        stored.push(summary);
      };
      assert.equal(await extractDocument('document-1', 'extract-runone', dependencies), 'ready');
      const log = lines.map((line) => JSON.parse(line)).find((line) => line.event === 'extract_document' && line.outcome === 'ready');
      return { facts, notes: facts.filter((fact) => fact.fieldName === 't1.page_not_read'), summary: JSON.parse(stored[0]), log };
    };
    const shown = (notes: FactRow[]) => notes.map((note) => [note.pageNumber, note.fieldLabel, note.extractedValue, note.status, note.holdReason]);

    it('no page left out: no note, no count, and the same facts as before', async () => {
      const plain = await read({});
      const empty = await read({ ocrFailedPages: [], refusedPages: [] });
      assert.deepEqual(plain.notes, []);
      assert.equal('pagesNotRead' in plain.summary, false);
      assert.deepEqual(empty.facts, plain.facts);
      assert.equal('pagesNotRead' in empty.summary, false);
    });

    it('a page OCR failed on: one held note on that page, and every other fact unchanged', async () => {
      const plain = await read({});
      const failed = await read({ ocrFailedPages: ['3'] });
      assert.deepEqual(shown(failed.notes), [[3, 'Page 3', '', 'PENDING', pageNotReadHold(3)]]);
      assert.deepEqual(failed.facts.filter((fact) => fact.fieldName !== 't1.page_not_read'), plain.facts);
      assert.deepEqual(failed.summary.pagesNotRead, { ocrFailed: 1, refused: 0 });
      assert.deepEqual(failed.log.pagesNotRead, { ocrFailed: 1, refused: 0 });
    });

    it('a refused page: the same words, counted apart, never counted twice when both lists name it', async () => {
      const refused = await read({ ocrFailedPages: ['4'], refusedPages: ['4', '5'] });
      assert.deepEqual(shown(refused.notes), [
        [4, 'Page 4', '', 'PENDING', pageNotReadHold(4)],
        [5, 'Page 5', '', 'PENDING', pageNotReadHold(5)],
      ]);
      assert.deepEqual(refused.summary.pagesNotRead, { ocrFailed: 0, refused: 2 });
      // the sentence is the same for both causes and names no cause
      assert.doesNotMatch(pageNotReadHold(4), /sin|refus|ocr|social/i);
    });

    // #977 (PM, 17 Nov): a refused page with a stored reason says why; one without keeps the old words
    it('a refused page with a stored reason: the note names the page and why, by the stage’s fixed words', async () => {
      const refused = await read({
        refusedPages: ['3', '4', '5'],
        refusedPageReasons: ['3 answer comb_in_table_block ddd_|_ddd_|_ddd', '3 page blocks_joined ddd', '4 gate a_page_with_no_words ', 'not a reason', '9 reader no_words '],
      });
      assert.deepEqual(shown(refused.notes), [
        [3, 'Page 3', '', 'PENDING', pageRefusedHold(3, 'answer')],
        [4, 'Page 4', '', 'PENDING', pageRefusedHold(4, 'gate')],
        [5, 'Page 5', '', 'PENDING', pageNotReadHold(5)],
      ]);
      assert.equal(pageRefusedHold(3, 'answer'), 'Page 3 was left out because the text read from it had a run of digits that could be a SIN. None of its values are here. Check that page in the original file.');
      for (const stage of ['reader', 'gate', 'answer', 'page'] as const) assert.doesNotMatch(pageRefusedHold(7, stage).replace('Page 7', ''), /[0-9]/);
    });

    // #988 (CR-1 on #992, product ruling): one rule, whatever the page was left out for
    for (const [cause, lists] of [
      ['left out because the reader stayed too slow (kept in the refused list)', { refusedPages: ['9'] }],
      ['refused for a SIN', { refusedPages: ['9'] }],
      ['one OCR failed on', { ocrFailedPages: ['9'] }],
    ] as Array<[string, { ocrFailedPages?: string[]; refusedPages?: string[] }]>) {
      it(`a page ${cause}: every tax line no read page prints ends held on that page, none “not in file”`, async () => {
        const plain = await read({});
        const unread = await read(lists);
        assert.ok(plain.summary.lines.notPrinted > 0);
        assert.equal(unread.summary.lines.notPrinted, 0);
        assert.equal(unread.summary.lines.heldPageNotRead.length, plain.summary.lines.notPrinted);
        assert.deepEqual(unread.summary.lines.pagesNotRead, [9]);
        assert.deepEqual([unread.summary.lines.read, unread.summary.lines.blank, unread.summary.lines.held], [plain.summary.lines.read, plain.summary.lines.blank, plain.summary.lines.held]);
        // the log keeps counts only
        assert.equal(unread.log.lines.heldPageNotRead, plain.summary.lines.notPrinted);
      });
    }

    it('every page read: lines no page prints stay “not in file”, as before', async () => {
      const plain = await read({ ocrFailedPages: [], refusedPages: [] });
      assert.ok(plain.summary.lines.notPrinted > 0);
      assert.equal('heldPageNotRead' in plain.summary.lines, false);
    });

    it('a page that has its words is never noted, whatever the lists say; a bad entry is ignored', async () => {
      const listed = await read({ ocrFailedPages: ['1', 'x', '0', '3'], refusedPages: ['2'] });
      assert.deepEqual(shown(listed.notes), [[3, 'Page 3', '', 'PENDING', pageNotReadHold(3)]]);
      assert.deepEqual(listed.summary.pagesNotRead, { ocrFailed: 1, refused: 0 });
    });
  });

  it('fails when no value survives the checks, writing no facts', async () => {
    const empty = { ...SYNTHETIC_T1_ANSWER, lines: [], tax_year: { raw_text: '2024', word_ids: ['w999'], confidence: 1 } };
    const blank = { raw_text: '', word_ids: [], confidence: 0 };
    const answer = { ...empty, first_name: blank, last_name: blank, date_of_birth: blank, email: blank };
    const network: Network = async () => ({
      status: 200,
      text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) }, finish_reason: 'stop' }] }),
    });
    // #978: a year printed beside the title would be read from the page, so this page prints none
    const pages = SYNTHETIC_T1_PAGES.map((page) => ({ ...page, words: page.words.map((word) => (word.text === '2024' ? { ...word, text: 'Year' } : word)) }));
    const { document, facts, lines, dependencies } = harness({ network, pages });
    assert.equal(await extractDocument('document-1', 'extract-runone', dependencies), 'failed');
    assert.equal(document.failureReason, EXTRACT_SENTENCES.noValues);
    assert.equal(facts.length, 0);
    const summary = JSON.parse(lines[lines.length - 1]);
    assert.equal(summary.dropped.unknownWord, 1);
  });

  // #818: every single field ends as one outcome, and the summary says which
  it('holds a single field a check dropped, or one the form always prints and the reader left blank, reads a blank date of birth from the page, and names each outcome', async () => {
    const blank = { raw_text: '', word_ids: [], confidence: 0 };
    const answer = {
      ...SYNTHETIC_T1_ANSWER,
      // cites a word the page doesn't have; reads as a name the cited word doesn't print
      first_name: { raw_text: 'Avery', word_ids: ['w999'], confidence: 1 },
      last_name: { raw_text: 'Testkase', word_ids: ['w11'], confidence: 1 },
      date_of_birth: blank,
      email: blank,
    };
    const network: Network = async () => ({
      status: 200,
      text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) }, finish_reason: 'stop' }] }),
    });
    const { facts, lines, dependencies } = harness({ network });
    const stored: string[] = [];
    dependencies.storeReadingSummary = async (_documentId, _runId, summary) => {
      stored.push(summary);
    };
    assert.equal(await extractDocument('document-1', 'extract-runone', dependencies), 'ready');
    const single = (fieldName: string) => facts.find((fact) => fact.fieldName === fieldName);
    assert.equal(single('t1.tax_year')?.holdReason, null);
    assert.deepEqual(
      ['t1.first_name', 't1.last_name', 't1.date_of_birth'].map((fieldName) => [single(fieldName)?.extractedValue, single(fieldName)?.holdReason, single(fieldName)?.pageNumber]),
      [
        ['', MISMATCH_DROP_HOLD, 1],
        ['', MISMATCH_DROP_HOLD, 1],
        // the real re-read after #842: the reader answered nothing for the date page 1 prints; the
        // page prints no "Identification", so it is held, with its value (CR-1's B1 on #850)
        ['1980-05-17', DATE_FROM_PAGE_HOLD, 1],
      ],
    );
    // #830: the page prints an address the reader didn't give, so the email is held, empty
    assert.deepEqual([single('t1.email')?.extractedValue, single('t1.email')?.holdReason], ['', NOT_FOUND_HOLD]);
    const outcomes = {
      't1.tax_year': 'kept',
      't1.first_name': 'held:unknownWord',
      't1.last_name': 'held:evidenceMismatch',
      't1.date_of_birth': 'held',
      't1.email': 'held:notFound',
    };
    const logged = JSON.parse(lines[lines.length - 1]);
    assert.deepEqual(logged.singleFields, outcomes);
    assert.deepEqual(JSON.parse(stored[0]).singleFields, outcomes);
    // names only: the field the page's own words gave
    assert.deepEqual(logged.singleFieldsFromPage, ['t1.date_of_birth']);
    assert.deepEqual(JSON.parse(stored[0]).singleFieldsFromPage, ['t1.date_of_birth']);
    // #840: a dropped field's cited words, by shape only ("?" for an id the page doesn't have)
    const shapes = { 't1.first_name': ['?'], 't1.last_name': ['a'] };
    assert.deepEqual(logged.singleDropShapes, shapes);
    assert.deepEqual(JSON.parse(stored[0]).singleDropShapes, shapes);
    // #948: why the answer didn't match, a reason's name only
    assert.deepEqual(logged.singleMismatchReasons, { 't1.last_name': 'noRun' });
    assert.deepEqual(JSON.parse(stored[0]).singleMismatchReasons, { 't1.last_name': 'noRun' });
    // field names and outcomes only: never the reader's value nor a word id
    for (const text of [...lines, ...stored]) {
      for (const value of ['Avery', 'Testkase', 'Testcase', '1980', 'example.com', 'w999', 'w11']) assert.equal(text.includes(value), false, value);
    }
  });

  // #830: an email box the return prints and the filer left empty is "blank"; it is
  // "not printed" only when no identification page prints the email's label. An address printed
  // there that the reader didn't give is held, never blank (PM, 11-13).
  it('calls an email the filer left out blank under its printed label, held when an address is printed, not printed with no label', async () => {
    const blank = { raw_text: '', word_ids: [], confidence: 0 };
    const answer = { ...SYNTHETIC_T1_ANSWER, email: blank };
    const network: Network = async () => ({
      status: 200,
      text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) }, finish_reason: 'stop' }] }),
    });
    const EMPTY_BOX = 'Yes';
    // page 1's words renamed, so the word ids stay the same; page 2 gets words added after its last
    const pagesOf = (renamed: Record<string, string>, addedToPage2: string[] = []): PageWordsFile[] =>
      SYNTHETIC_T1_PAGES.map((one) => {
        if (one.pageNumber === 1) return { ...one, words: one.words.map((word) => ({ ...word, text: renamed[word.text] ?? word.text })) };
        const last = one.words[one.words.length - 1];
        const added = addedToPage2.map((text, at) => ({ ...last, text, line: 'added', boxX: 0.05 + at * 0.1, boxY: last.boxY + 0.05 }));
        return { ...one, words: [...one.words, ...added] };
      });
    const noAddress = { 'avery@example.com': EMPTY_BOX };
    const noLabel = { ...noAddress, Email: 'Contact', address: 'note' };
    const cases: [string, PageWordsFile[], string][] = [
      ['the label, an empty box', pagesOf(noAddress), 'blank'],
      ['the French label', pagesOf({ ...noAddress, Email: 'Adresse', address: 'courriel' }), 'blank'],
      ['the label spelled e-mail', pagesOf({ ...noAddress, Email: 'E-mail' }), 'blank'],
      ['an address printed the reader didn’t give', SYNTHETIC_T1_PAGES, 'held:notFound'],
      ['no label', pagesOf(noLabel), 'notPrinted'],
      // the label on a page that is not the identification page
      ['the label only on another page', pagesOf(noLabel, ['Email', 'address']), 'notPrinted'],
    ];
    for (const [name, pages, expected] of cases) {
      const { facts, lines, dependencies } = harness({ network, pages });
      assert.equal(await extractDocument('document-1', 'extract-runone', dependencies), 'ready', name);
      assert.equal(JSON.parse(lines[lines.length - 1]).singleFields['t1.email'], expected, name);
      const email = facts.filter((fact) => fact.fieldName === 't1.email');
      // held: one empty value for a person, on the identification page; otherwise none
      assert.deepEqual(
        email.map((fact) => [fact.extractedValue, fact.holdReason, fact.pageNumber]),
        expected === 'held:notFound' ? [['', NOT_FOUND_HOLD, 1]] : [],
        name,
      );
    }
    // #988 (CR-1 on #992): with a page left unread, an email no read page prints may be on it
    for (const lists of [{ refusedPages: ['9'] }, { ocrFailedPages: ['9'] }]) {
      const { lines, dependencies } = harness({ network, pages: pagesOf(noLabel), ...lists });
      assert.equal(await extractDocument('document-1', 'extract-runone', dependencies), 'ready');
      assert.equal(JSON.parse(lines[lines.length - 1]).singleFields['t1.email'], 'held:pageNotRead');
    }
  });

  // a document whose words show a SIN stops before any reader, so a SIN drop is told by its words alone
  it('says why a dropped single field is held: a SIN, a value it couldn’t read, or words that don’t match', () => {
    assert.equal(singleDropHold('sinShown'), SIN_DROP_HOLD);
    assert.equal(singleDropHold('unreadableValue'), UNREADABLE_DROP_HOLD);
    for (const reason of ['unknownWord', 'twoPages', 'evidenceMismatch', 'otherLine'] as const) assert.equal(singleDropHold(reason), MISMATCH_DROP_HOLD, reason);
  });

  it('fails with a plain reason when a words file cannot be opened', async () => {
    const { document, dependencies } = harness();
    dependencies.readWordsFile = async () => Buffer.from('not json');
    assert.equal(await extractDocument('document-1', 'extract-runone', dependencies), 'failed');
    assert.equal(document.failureReason, EXTRACT_SENTENCES.wordsUnreadable);
  });

  it('logs counts and codes only: no value, word, name or document id', async () => {
    const { lines, dependencies } = harness();
    await extractDocument('document-1', 'extract-runone', dependencies);
    const logged = lines.join('\n');
    for (const text of ['document-1', PERSON_ID, 'Avery', 'Testcase', 'avery@example.com', '62000.00', '62,000.00', '1980-05-17', 'Employment', '/file/']) {
      assert.equal(logged.includes(text), false, text);
    }
    const summary = JSON.parse(lines[lines.length - 1]);
    assert.equal(summary.event, 'extract_document');
    assert.equal(summary.outcome, 'ready');
    assert.equal(summary.facts, SYNTHETIC_T1_EXPECTED.length);
    assert.equal(summary.pages, 2);
    assert.equal(summary.words, 57);
    assert.equal(summary.dropped.total, 0);
  });
});

describe('reading a notice of assessment’s values', () => {
  // #833: the codes every notice prints that the synthetic one doesn't, held empty on its first page
  const missingCodes = ['35000', '42000', '42800', '61500'];
  const missingNotes = missingCodes.map((code) => ({ fieldName: `noa.line_${code}_${NOA_ROW_BOOK.name(code)}`, extractedValue: '', pageNumber: 1 }));
  const noticeHarness = () =>
    harness({
      network: replayNetwork([loadRecording('mistral', CHAT_PATH, 'synthetic-noa')]) as Network,
      documentFamily: 'NOA',
      pages: SYNTHETIC_NOA_PAGES,
      // the recorded answer carries the rows: the AI's reading, as before #879
      environment: { ...ENVIRONMENT, [NOA_ROWS_VARIABLE]: 'ai' },
    });

  // #936: a notice's unread page is noted as a T1's is
  it('names a page of the notice that could not be read in one held note', async () => {
    const plain = noticeHarness();
    assert.equal(await extractDocument('document-1', 'extract-runone', plain.dependencies), 'ready');
    const { dependencies, facts } = harness({
      network: replayNetwork([loadRecording('mistral', CHAT_PATH, 'synthetic-noa')]) as Network,
      documentFamily: 'NOA',
      pages: SYNTHETIC_NOA_PAGES,
      environment: { ...ENVIRONMENT, [NOA_ROWS_VARIABLE]: 'ai' },
      refusedPages: [String(SYNTHETIC_NOA_PAGES.length + 1)],
    });
    assert.equal(await extractDocument('document-1', 'extract-runone', dependencies), 'ready');
    const page = SYNTHETIC_NOA_PAGES.length + 1;
    assert.deepEqual(
      facts.filter((fact) => fact.fieldName === 'noa.page_not_read').map((fact) => [fact.pageNumber, fact.extractedValue, fact.holdReason]),
      [[page, '', pageNotReadHold(page)]],
    );
    assert.deepEqual(facts.filter((fact) => fact.fieldName !== 'noa.page_not_read'), plain.facts);
  });

  // #843: every amount the notice prints ends as one outcome
  it('counts every amount printed on the synthetic NOA', async () => {
    const { dependencies } = noticeHarness();
    const stored: string[] = [];
    dependencies.storeReadingSummary = async (_documentId, _runId, summary) => {
      stored.push(summary);
    };
    assert.equal(await extractDocument('document-1', 'extract-runone', dependencies), 'ready');
    assert.equal(JSON.parse(stored[0]).printedAmounts.line, '18 amounts printed: 9 read, 2 for you to check, 1 for another year, 6 not values, 0 in the form’s own text, 0 missed on numbered lines, 0 scratch math not read');
  });

  it('turns the synthetic NOA into Pending facts on the holder, every printed row with them', async () => {
    const { document, facts, dependencies } = noticeHarness();

    assert.equal(await extractDocument('document-1', 'extract-runone', dependencies), 'ready');
    assert.deepEqual(
      facts.map(({ fieldName, extractedValue, pageNumber }) => ({ fieldName, extractedValue, pageNumber })),
      [...SYNTHETIC_NOA_EXPECTED, ...missingNotes],
    );
    for (const fact of facts) {
      assert.equal(fact.status, 'PENDING');
      assert.equal(fact.subject, 'HOLDER');
      assert.equal(fact.personId, PERSON_ID);
      assert.equal(checkFactOwner(fact), undefined);
      // #971: the printed row's label ends in a year, so it files under that year, not the notice's
      const printedYear = fact.fieldName === 'noa.row_rrsp_deduction_limit_for';
      assert.equal(fact.valueYear, printedYear ? 2025 : null, fact.fieldName);
      assert.equal(fact.valueYearBasis, printedYear ? 'OWN' : fact.fieldName === 'noa.rrsp_deduction_limit' ? 'NEXT_YEAR' : 'DOCUMENT', fact.fieldName);
      assert.notEqual(fact.holdReason, NO_TAX_YEAR_HOLD);
    }
    assert.deepEqual(
      facts.filter((fact) => fact.holdReason !== null).map((fact) => fact.fieldName),
      // ruling A (PM, 11-20): the confirmed limit row, one year and one amount, is no longer held
      [
        'noa.row_unused_rrsp_contributions',
        'noa.row_available_contribution_room',
        ...missingNotes.map((note) => note.fieldName),
      ],
    );
    assert.equal(document.status, 'READY');
  });

  it('logs counts and codes only: no value, word or name', async () => {
    const { lines, dependencies } = noticeHarness();
    await extractDocument('document-1', 'extract-runone', dependencies);
    const logged = lines.join('\n');
    for (const text of ['document-1', PERSON_ID, 'Avery', 'Testcase', '1204.11', '1,204.11', '18,500.00', 'Refund', 'RRSP']) {
      assert.equal(logged.includes(text), false, text);
    }
    const summary = JSON.parse(lines[lines.length - 1]);
    assert.equal(summary.facts, SYNTHETIC_NOA_EXPECTED.length + missingNotes.length);
    assert.equal(summary.words, 73);
    assert.equal(summary.dropped.total, 0);
  });

  // #833: the notice's rows and single fields end as one outcome each, as the T1's do
  it('stores the notice’s line outcomes and each single field’s, counted in the log', async () => {
    const { lines, dependencies } = noticeHarness();
    const stored: string[] = [];
    dependencies.storeReadingSummary = async (_documentId, _runId, summary) => {
      stored.push(summary);
    };
    assert.equal(await extractDocument('document-1', 'extract-runone', dependencies), 'ready');
    const read = ['15000', '23600', '26000', '43500', '48200'];
    const notPrinted = NOA_ROW_BOOK.codes.size - read.length - missingCodes.length;
    const logged = JSON.parse(lines[lines.length - 1]);
    assert.deepEqual(logged.lines, { listed: NOA_ROW_BOOK.codes.size, read: 5, blank: 0, held: 4, notPrinted, offList: 0, rowsOffBook: 5 });
    assert.deepEqual(JSON.parse(stored[0]).lines, { listed: NOA_ROW_BOOK.codes.size, read, blank: [], held: missingCodes, notPrinted, offList: 0, rowsOffBook: 5 });
    assert.deepEqual(
      logged.singleFields,
      Object.fromEntries(SCHEMA_PACK.NOA.singleFields.map((field) => [field.fieldName, 'kept'])),
    );
  });

  it('holds the tax year, name and incomes when not found, and reads a printed line the reader left out', async () => {
    const blank = { raw_text: '', word_ids: [], confidence: 0 };
    const answer = {
      ...SYNTHETIC_NOA_ANSWER,
      tax_year: blank,
      taxpayer_name: blank,
      net_income: blank,
      refund: blank,
      lines: SYNTHETIC_NOA_ANSWER.lines.filter((row) => row.line_code.raw_text !== '43500'),
    };
    const network: Network = async () => ({
      status: 200,
      text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) }, finish_reason: 'stop' }] }),
    });
    const { facts, lines, dependencies } = harness({ network, documentFamily: 'NOA', pages: SYNTHETIC_NOA_PAGES, environment: { ...ENVIRONMENT, [NOA_ROWS_VARIABLE]: 'ai' } });
    assert.equal(await extractDocument('document-1', 'extract-runone', dependencies), 'ready');
    const held = (fieldName: string) => facts.filter((fact) => fact.fieldName === fieldName).map((fact) => [fact.extractedValue, fact.holdReason]);
    for (const fieldName of ['noa.tax_year', 'noa.taxpayer_name', 'noa.net_income']) assert.deepEqual(held(fieldName), [['', NOT_FOUND_HOLD]], fieldName);
    // #841: read off its printed line by the rules
    assert.deepEqual(held('noa.line_43500_total_payable'), [['11250.40', null]]);
    // a balance owing prints no refund: not printed, no fact
    assert.deepEqual(held('noa.refund'), []);
    const logged = JSON.parse(lines[lines.length - 1]);
    assert.deepEqual(
      [logged.singleFields['noa.tax_year'], logged.singleFields['noa.taxpayer_name'], logged.singleFields['noa.net_income'], logged.singleFields['noa.refund']],
      ['held:notFound', 'held:notFound', 'held:notFound', 'notPrinted'],
    );
    assert.deepEqual(held('noa.line_35000_total_federal_non_refundable_tax_credits'), [['', MISSING_LINE_HOLD]]);
    assert.equal(logged.lines.held, missingCodes.length);
    assert.equal(logged.lines.read, 5);
  });
});

// #879: who reads a notice's rows. The tests above pin the AI's reading (ai); these, the rules'.
describe('a notice’s rows by the rules, the AI, or both counted', () => {
  type Sent = { max_tokens: number; messages: { content: string }[]; response_format: { json_schema: { schema: { properties: Record<string, unknown> } } } };
  const { taxpayer_name } = SYNTHETIC_NOA_ANSWER;
  const reply = (answer: unknown) => ({ status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) }, finish_reason: 'stop' }] }) });
  const run = async (mode: string | undefined, answer: unknown, runId = 'extract-runone', status = 200, pages = SYNTHETIC_NOA_PAGES) => {
    const sent: Sent[] = [];
    const network: Network = async (_url, init) => {
      sent.push(JSON.parse(String(init?.body)) as Sent);
      return status === 200 ? reply(answer) : { status, text: async () => '{}' };
    };
    const ran = harness({ network, documentFamily: 'NOA', pages, environment: { ...ENVIRONMENT, ...(mode === undefined ? {} : { [NOA_ROWS_VARIABLE]: mode }) } });
    const outcome = await extractDocument('document-1', runId, ran.dependencies);
    return { ...ran, sent, outcome, summary: JSON.parse(ran.lines[ran.lines.length - 1]) };
  };
  const values = (facts: FactRow[]) => facts.map(({ fieldName, extractedValue, pageNumber, holdReason }) => [fieldName, extractedValue, pageNumber, holdReason]).sort();
  const RULES_COUNT = '18 amounts printed: 7 read, 4 for you to check, 1 for another year, 6 not values, 0 in the form’s own text, 0 missed on numbered lines, 0 scratch math not read';
  const asked = (sent: Sent) => Object.keys(sent.response_format.json_schema.schema.properties).sort();

  // the labels the synthetic notice prints that the row book doesn't have
  const OFF_BOOK = ['refund_from_this_assessment', 'balance_from_previous_assessment', 'account_balance', 'unused_rrsp_contributions', 'available_contribution_room'].map((label) => `noa.row_${label}`);

  it('rules, the default: asks the AI for the name and no row, once', async () => {
    const rules = await run(undefined, { taxpayer_name });
    const ai = await run('ai', SYNTHETIC_NOA_ANSWER);
    assert.equal(rules.outcome, 'ready');
    assert.equal(rules.modelCalls.length, 1);
    assert.equal(rules.sent.length, 1);
    assert.deepEqual(asked(rules.sent[0]), ['taxpayer_name']);
    assert.deepEqual(asked(ai.sent[0]), ['kind', 'lines', 'net_income', 'refund', 'rrsp_deduction_limit', 'tax_year', 'taxable_income', 'taxpayer_name', 'total_income']);
    // the answer's room and the question both get smaller; the page words sent are the same
    assert.equal(rules.sent[0].max_tokens, 2_000);
    assert.equal(ai.sent[0].max_tokens, SCHEMA_PACK.NOA.maxOutputTokens);
    assert.ok(rules.summary.estimatedInputTokens < ai.summary.estimatedInputTokens);
    assert.equal(rules.sent[0].messages[1].content.replace(/[a-z]{12}/g, ''), ai.sent[0].messages[1].content.replace(/[a-z]{12}/g, ''));
    assert.deepEqual(rules.summary.noaRows, { mode: 'rules' });
    assert.deepEqual(ai.summary.noaRows, { mode: 'ai' });
  });

  it('rules: stores what the AI’s reading stored, and holds the rows whose label the row book doesn’t have', async () => {
    const rules = await run('rules', { taxpayer_name });
    const ai = await run('ai', SYNTHETIC_NOA_ANSWER);
    const NOTE = 'noa.amounts_not_read';
    // each such row is kept under its printed label with its amount, and held for its label (the team’s D1)
    const held = (fact: FactRow): FactRow => (OFF_BOOK.includes(fact.fieldName) ? { ...fact, holdReason: fact.holdReason === null ? UNKNOWN_LABEL_HOLD : `${fact.holdReason} ${UNKNOWN_LABEL_HOLD}` } : fact);
    assert.deepEqual(values(rules.facts), values(ai.facts.map(held)));
    assert.equal(rules.facts.filter((fact) => OFF_BOOK.includes(fact.fieldName)).length, OFF_BOOK.length);
    assert.deepEqual(rules.summary.singleFields, ai.summary.singleFields);
    assert.deepEqual(rules.summary.lines, ai.summary.lines);
    assert.equal(ai.summary.lines.rowsOffBook, OFF_BOOK.length);
    // no amount is missed or left as the form's own text: the held rows are for a person to check
    assert.equal(ai.summary.printedAmounts.line, '18 amounts printed: 9 read, 2 for you to check, 1 for another year, 6 not values, 0 in the form’s own text, 0 missed on numbered lines, 0 scratch math not read');
    assert.equal(rules.summary.printedAmounts.line, RULES_COUNT);
    assert.equal(rules.facts.some((fact) => fact.fieldName === NOTE), false);
  });

  // #1089 (CR-1's P3): the side read off the page is on the row stored, a full stop after it or not
  it('rules: each row’s printed CR or DR reaches the stored row', async () => {
    const stopped = SYNTHETIC_NOA_PAGES.map((page) => ({ ...page, words: page.words.map((word) => (word.text === 'DR' ? { ...word, text: 'DR.' } : word)) }));
    for (const pages of [SYNTHETIC_NOA_PAGES, stopped]) {
      const { facts } = await run('rules', { taxpayer_name }, 'extract-runone', 200, pages);
      const sides = facts.filter((fact) => fact.printedSide !== undefined).map((fact) => [fact.fieldName, fact.printedSide]).sort();
      assert.deepEqual(sides, [
        ['noa.row_account_balance', 'CR'],
        ['noa.row_balance_from_previous_assessment', 'DR'],
        ['noa.row_refund_from_this_assessment', 'CR'],
      ]);
    }
  });

  it('rules: the same pages give the same rows, holds and hold text on every run, and a reply carrying rows is no answer', async () => {
    const first = await run('rules', { taxpayer_name });
    const second = await run('rules', { taxpayer_name }, 'extract-runtwo');
    assert.deepEqual(values(second.facts), values(first.facts));
    assert.deepEqual(second.summary.lines, first.summary.lines);
    assert.deepEqual(second.summary.printedAmounts, first.summary.printedAmounts);
    // rows and incomes nobody asked for, with other amounts: the reply fails its schema, and the
    // rules' rows are the same
    const noise = { ...SYNTHETIC_NOA_ANSWER, total_income: { raw_text: '1.00', word_ids: ['w5'], confidence: 0.9 }, lines: SYNTHETIC_NOA_ANSWER.lines.slice(0, 2) };
    const third = await run('rules', noise, 'extract-runthree');
    assert.equal(third.outcome, 'ready');
    assert.deepEqual(third.summary.aiFailed, { invalidOutput: 1 });
    const rows = (facts: FactRow[]) => values(facts.filter((fact) => /^noa\.(line|row)_/.test(fact.fieldName)));
    assert.deepEqual(rows(third.facts), rows(first.facts));
    assert.deepEqual(third.facts.filter((fact) => fact.fieldName === 'noa.total_income').map((fact) => fact.extractedValue), ['62000.00']);
  });

  // #1113: the refund row printed, its amount unreadable: the field is held, never not printed
  it('rules: holds a printed refund whose amount can’t be read, as unreadable', async () => {
    const pages = SYNTHETIC_NOA_PAGES.map((one) => ({ ...one, words: one.words.map((word) => (word.text === '1,204.11' ? { ...word, text: '1,2O4.11' } : word)) }));
    const garbled = await run('rules', { taxpayer_name }, 'extract-runone', 200, pages);
    assert.equal(garbled.summary.singleFields['noa.refund'], 'held:unreadableValue');
    assert.deepEqual(garbled.facts.filter((fact) => fact.fieldName === 'noa.refund').map((fact) => [fact.extractedValue, fact.holdReason]), [['', UNREADABLE_DROP_HOLD]]);
  });

  it('rules: when the AI fails the rows and incomes are still stored, and only the fields it was asked are held', async () => {
    const down = await run('rules', {}, 'extract-runone', 500);
    const up = await run('rules', { taxpayer_name });
    assert.equal(down.outcome, 'ready');
    assert.deepEqual(down.summary.aiFailed, { noAnswer: 1 });
    const theirs = ['noa.taxpayer_name'];
    for (const fieldName of theirs) {
      assert.deepEqual(down.facts.filter((fact) => fact.fieldName === fieldName).map((fact) => [fact.extractedValue, fact.holdReason]), [['', AI_MISSING_HOLD]], fieldName);
      assert.equal(down.summary.singleFields[fieldName], 'held:aiFailed', fieldName);
    }
    for (const fieldName of ['noa.kind', 'noa.tax_year', 'noa.total_income', 'noa.net_income', 'noa.taxable_income', 'noa.refund', 'noa.rrsp_deduction_limit']) assert.equal(down.summary.singleFields[fieldName], 'kept', fieldName);
    const rows = (facts: FactRow[]) => values(facts.filter((fact) => /^noa\.(line|row)_/.test(fact.fieldName))).map(([fieldName, value]) => [fieldName, value]);
    assert.deepEqual(rows(down.facts), rows(up.facts));
    assert.deepEqual(down.summary.lines, up.summary.lines);
    // the limit needs no AI now: the year it is for comes from the tax year the rules read
    assert.deepEqual(down.facts.filter((fact) => fact.fieldName === 'noa.rrsp_deduction_limit').map((fact) => [fact.extractedValue, fact.holdReason]), [['18500.00', null]]);
  });

  // #1042 (PM on CR-2's B1): the one send refused by a fake gate, for what its pages showed
  const refusedRun = async (reason: string) => {
    const ran = harness({ documentFamily: 'NOA', pages: SYNTHETIC_NOA_PAGES });
    ran.dependencies.callModel = async () => {
      ran.modelCalls.push(1);
      throw new SinGateRefusedError(reason);
    };
    const outcome = await extractDocument('document-1', 'extract-runone', ran.dependencies);
    return { ...ran, outcome, summary: JSON.parse(ran.lines[ran.lines.length - 1]) };
  };
  const NOTICE_REFUSED = 'Pages 1 and 2 may show a SIN, so they were not sent to the AI reader; any value read from them is held for you to check.';
  for (const [rule, reason] of [['unmasked_sin', 'a SIN remained'], ['uncleared_page', 'a page the redactor did not clear']]) {
    it(`rules: ${rule} on the one send keeps every value the rules read, each held with the SIN note, none clean, under one note`, async () => {
      const refused = await refusedRun(reason);
      const up = await run('rules', { taxpayer_name });
      assert.equal(refused.outcome, 'ready');
      assert.equal(refused.document.status, 'READY');
      assert.equal(refused.modelCalls.length, 1);
      assert.equal(refused.summary.gateRule, rule);
      assert.equal(refused.summary.gateRefusedSends, 1);
      assert.deepEqual([...new Set(refused.facts.map((fact) => fact.pageNumber))].sort(), [1, 2]);
      // nothing clean, and nothing vanished: the same values as a run the AI answered, less the AI's own
      assert.deepEqual(refused.facts.filter((fact) => !isHeld(fact)), []);
      const theirs = ['noa.taxpayer_name'];
      const kept = (facts: FactRow[]) => values(facts.filter((fact) => fact.extractedValue !== '' && !theirs.includes(fact.fieldName))).map(([fieldName, value, pageNumber]) => [fieldName, value, pageNumber]);
      assert.ok(kept(up.facts).length > 10);
      assert.deepEqual(kept(refused.facts), kept(up.facts));
      for (const fact of refused.facts.filter((one) => one.extractedValue !== '')) assert.ok(fact.holdReason?.includes(NOTICE_REFUSED), fact.fieldName);
      // the AI's fields: the SIN note, never "didn't finish"
      for (const fieldName of theirs) {
        assert.deepEqual(refused.facts.filter((fact) => fact.fieldName === fieldName).map((fact) => [fact.extractedValue, fact.holdReason]), [['', NOTICE_REFUSED]], fieldName);
        assert.equal(refused.summary.singleFields[fieldName], 'held:gateRefused', fieldName);
      }
      assert.equal(refused.summary.singleFields['noa.tax_year'], 'held:gateRefused');
      assert.equal(refused.facts.some((fact) => fact.holdReason === AI_MISSING_HOLD), false);
      assert.deepEqual(
        refused.facts.filter((fact) => fact.fieldName === `noa.${PAGE_NOT_READ}`).map(({ fieldLabel, pageNumber, holdReason }) => [fieldLabel, pageNumber, holdReason]),
        [['Pages 1 and 2', 1, NOTICE_REFUSED]],
      );
      assert.doesNotMatch(JSON.stringify(refused.facts.map(({ fieldName, fieldLabel, extractedValue, holdReason }) => [fieldName, fieldLabel, extractedValue, holdReason])), /\d{9}/);
    });
  }

  it('rules: the limit is the line for the year after the tax year the rules read, never a later year’s', async () => {
    const word = (text: string, index: number) => ({ text, line: 'l1', boxX: 0.05 + index * 0.1, boxY: 0.05, boxWidth: 0.08, boxHeight: 0.03, confidence: null });
    const later = { pageNumber: 3, words: ['RRSP', 'deduction', 'limit', 'for', '2026', '33,810.00'].map(word), text: '', blocks: [], flags: [] };
    const ran = await run('rules', { taxpayer_name }, 'extract-runone', 200, [...SYNTHETIC_NOA_PAGES, later]);
    assert.deepEqual(ran.facts.filter((fact) => fact.fieldName === 'noa.rrsp_deduction_limit').map((fact) => [fact.extractedValue, fact.holdReason]), [['18500.00', null]]);
  });

  it('ai: an AI failure fails the run, as it always did', async () => {
    const down = await run('ai', {}, 'extract-runone', 500);
    assert.notEqual(down.outcome, 'ready');
    assert.equal(down.facts.length, 0);
  });

  it('compare: one call, the AI’s reading stored, and the log counts where the rules’ differs', async () => {
    const ai = await run('ai', SYNTHETIC_NOA_ANSWER);
    const same = await run('compare', SYNTHETIC_NOA_ANSWER);
    assert.equal(same.modelCalls.length, 1);
    assert.equal(same.sent.length, 1);
    assert.deepEqual(asked(same.sent[0]), asked(ai.sent[0]));
    assert.deepEqual(values(same.facts), values(ai.facts));
    assert.equal(same.summary.noaRows.mode, 'compare');
    // the rows off the row book: the same amounts under the same names, held only by the rules
    // the refund is a rule field now (#879), the same on both
    assert.deepEqual(same.summary.noaRows, { mode: 'compare', same: 13, differ: 0, holdOnly: OFF_BOOK.length, onlyAi: 0, onlyRules: 0 });
    // an AI answer that reads an income from another row
    const differs = await run('compare', { ...SYNTHETIC_NOA_ANSWER, net_income: SYNTHETIC_NOA_ANSWER.total_income });
    assert.equal(differs.modelCalls.length, 1);
    assert.deepEqual(differs.facts.filter((fact) => fact.fieldName === 'noa.net_income').map((fact) => fact.extractedValue), ['62000.00']);
    assert.deepEqual(differs.summary.noaRows, { mode: 'compare', same: 12, differ: 1, holdOnly: OFF_BOOK.length, onlyAi: 0, onlyRules: 0 });
    const logged = differs.lines.join('\n');
    for (const text of ['62000', '62,000', 'Avery', 'Balance']) assert.equal(logged.includes(text), false, text);
  });

  it('compare: a fault in the rules’ reading is counted by its kind and never stops the run', async () => {
    const ai = await run('ai', SYNTHETIC_NOA_ANSWER);
    const rules = SCHEMA_PACK.NOA.ruleAnswer;
    assert.ok(rules !== undefined);
    const read = rules.read;
    rules.read = () => {
      throw new RangeError('a made-up fault');
    };
    try {
      const faulted = await run('compare', SYNTHETIC_NOA_ANSWER);
      assert.equal(faulted.outcome, 'ready');
      assert.deepEqual(values(faulted.facts), values(ai.facts));
      assert.equal(faulted.summary.noaRowsFailed, 'RangeError');
      assert.deepEqual(faulted.summary.noaRows, { mode: 'compare', same: 0, differ: 0, holdOnly: 0, onlyAi: 0, onlyRules: 0 });
    } finally {
      rules.read = read;
    }
  });

  it('leaves a T1 as it was: no notice setting is read and none is logged', async () => {
    const plain = harness();
    const set = harness({ environment: { ...ENVIRONMENT, [NOA_ROWS_VARIABLE]: 'rules' } });
    await extractDocument('document-1', 'extract-runone', plain.dependencies);
    await extractDocument('document-1', 'extract-runone', set.dependencies);
    assert.deepEqual(set.facts, plain.facts);
    assert.equal('noaRows' in JSON.parse(set.lines[set.lines.length - 1]), false);
  });
});

describe('reading a T2: its Schedule 50, and its lines with no model', () => {
  const returnHarness = (pages = SYNTHETIC_T2_PAGES) =>
    harness({
      network: replayNetwork([loadRecording('mistral', CHAT_PATH, 'synthetic-t2')]) as Network,
      documentFamily: 'T2',
      pages,
      companyId: COMPANY_ID,
    });

  it('sends only the schedule’s pages and turns them into Pending facts on the company and its parties', async () => {
    const { document, facts, blocks, modelCalls, dependencies } = returnHarness();

    assert.equal(await extractDocument('document-1', 'extract-runone', dependencies), 'ready');
    assert.equal(modelCalls.length, 1);
    assert.deepEqual(
      facts.map(({ fieldName, extractedValue, pageNumber, partyIndex }) => ({ fieldName, extractedValue, pageNumber, partyIndex })),
      [...SYNTHETIC_T2_EXPECTED, ...SYNTHETIC_T2_ROW_EXPECTED],
    );
    // the line read with no model: on a page with no form number, a summary’s, so held (rule 11)
    assert.deepEqual(
      facts.filter((fact) => fact.pageNumber === 5).map(({ holdReason, confidence, valueYearBasis }) => ({ holdReason, confidence, valueYearBasis })),
      [{ holdReason: ROW_HOLDS[SUMMARY_ONLY], confidence: null, valueYearBasis: 'DOCUMENT' }],
    );
    for (const fact of facts) {
      assert.equal(fact.subject, fact.partyIndex === undefined ? 'COMPANY' : 'PARTY', fact.fieldName);
      // the document is linked to a person too; a T2's values are the company's alone
      assert.equal(fact.personId, null);
      assert.equal(fact.companyId, COMPANY_ID);
      assert.equal(checkFactOwner(fact), undefined);
      assert.equal(fact.status, 'PENDING');
    }
    assert.equal(document.status, 'READY');
    // pages 1, 2 and 5 never leave
    assert.match(blocks[0], /\[page 3\][\s\S]*\[page 4\]/);
    for (const text of ['[page 1]', '[page 2]', '[page 5]', 'Capital', 'revenue', 'Taxable', 'Schedules']) {
      assert.equal(blocks[0].includes(text), false, text);
    }
  });

  const refusingNetwork = () => {
    const calls = { sent: 0 };
    const network: Network = async () => {
      calls.sent += 1;
      return { status: 500, text: async () => '{}' };
    };
    return { calls, network };
  };

  // ruling 99 (main's rows_only plan, fix (c)): this replaces ruling 75's FAILED
  it('reads a T2 with no Schedule 50 by its lines alone: no call, no price, READY', async () => {
    const { calls, network } = refusingNetwork();
    const { document, facts, modelCalls, lines, dependencies } = harness({
      network,
      // no prices set: a run that makes no call never needs them
      environment: { [EXTRACT_MODEL_VARIABLE]: 'mistral-small-latest' },
      documentFamily: 'T2',
      pages: T2_WITHOUT_SCHEDULE_50,
      companyId: COMPANY_ID,
    });
    assert.equal(await extractDocument('document-1', 'extract-runone', dependencies), 'ready');
    assert.equal(modelCalls.length, 0);
    assert.equal(calls.sent, 0);
    assert.deepEqual(
      facts.map(({ fieldName, extractedValue, pageNumber, partyIndex }) => ({ fieldName, extractedValue, pageNumber, partyIndex })),
      SYNTHETIC_T2_ROW_EXPECTED,
    );
    for (const fact of facts) {
      assert.equal(fact.subject, 'COMPANY');
      assert.equal(fact.personId, null);
      assert.equal(fact.companyId, COMPANY_ID);
    }
    assert.equal(document.status, 'READY');
    const summary = JSON.parse(lines[lines.length - 1]);
    assert.equal(summary.pagesSent, 0);
    assert.deepEqual(summary.rows, { read: 1, checklist: 0, emptyBoxes: 0, summaryDuplicates: 0, blankColumns: 0, sinShown: 0, namesReadTwice: 0, yearEnd: 'model' });
    assert.equal(summary.sends, undefined);
  });

  // ruling 106: the lines alone need no model, so none is checked for
  it('reads a T2 with no Schedule 50 with no model set: READY, no call', async () => {
    const { calls, network } = refusingNetwork();
    const { document, facts, modelCalls, dependencies } = harness({
      network,
      environment: {},
      documentFamily: 'T2',
      pages: T2_WITHOUT_SCHEDULE_50,
      companyId: COMPANY_ID,
    });
    assert.equal(await extractDocument('document-1', 'extract-runone', dependencies), 'ready');
    assert.equal(modelCalls.length, 0);
    assert.equal(calls.sent, 0);
    assert.equal(facts.length, SYNTHETIC_T2_ROW_EXPECTED.length);
    assert.equal(document.status, 'READY');
  });

  // control for ruling 106: a call still needs a model, checked before it
  it('refuses a T2 with its Schedule 50 when no model is set, before any call, its lines stored nowhere', async () => {
    const { calls, network } = refusingNetwork();
    const { document, facts, modelCalls, dependencies } = harness({
      network,
      environment: {},
      documentFamily: 'T2',
      pages: SYNTHETIC_T2_PAGES,
      companyId: COMPANY_ID,
    });
    assert.equal(await extractDocument('document-1', 'extract-runone', dependencies), 'not_configured');
    assert.equal(modelCalls.length, 0);
    assert.equal(calls.sent, 0);
    assert.equal(facts.length, 0);
    assert.equal(document.extractionRunId, null);
    assert.equal(document.status, 'PROCESSING');
  });

  // the pages sent are never read for lines, even ones the lines' own Schedule 50 test would not skip
  it('reads no line on a page it sent to the model', async (context) => {
    const sender = SCHEMA_PACK.T2 as { pagesToSend: typeof schedulePages };
    context.mock.method(sender, 'pagesToSend', (pages: Parameters<typeof schedulePages>[0]) => [
      ...schedulePages(pages),
      ...pages.filter((page) => page.pageNumber === 5),
    ]);
    const { facts, blocks, modelCalls, dependencies } = returnHarness();
    assert.equal(await extractDocument('document-1', 'extract-runone', dependencies), 'ready');
    assert.equal(modelCalls.length, 1);
    assert.match(blocks[0], /\[page 5\]/);
    assert.deepEqual(
      facts.map(({ fieldName, extractedValue, pageNumber, partyIndex }) => ({ fieldName, extractedValue, pageNumber, partyIndex })),
      SYNTHETIC_T2_EXPECTED,
    );
  });

  // negative: main's no_pages plan. A rows-only run must never stand for a reading whose holders were missed.
  it('makes no call and reads no line when a page names Schedule 50 that the page test missed', async () => {
    const missed = t2Page(4, [
      { line: 'l1', words: ['Continued'] },
      { line: 'l2', words: ['T2', 'SCH', '50', 'E', '(24)'] },
    ]);
    assert.deepEqual(schedulePages([...T2_WITHOUT_SCHEDULE_50, missed]), []);
    const { calls, network } = refusingNetwork();
    const { document, facts, modelCalls, lines, dependencies } = harness({
      network,
      documentFamily: 'T2',
      pages: [...T2_WITHOUT_SCHEDULE_50, missed],
      companyId: COMPANY_ID,
    });
    assert.equal(await extractDocument('document-1', 'extract-runone', dependencies), 'failed');
    assert.equal(modelCalls.length, 0);
    assert.equal(calls.sent, 0);
    assert.equal(facts.length, 0);
    assert.equal(document.failureReason, EXTRACT_SENTENCES.noPages);
    const summary = JSON.parse(lines[lines.length - 1]);
    assert.equal(summary.reason, 'noPages');
    assert.equal(summary.rows, undefined);
  });

  // L3's condition on main: the schedule's call failing stores no line either
  it('stores no line when the Schedule 50 call fails', async () => {
    const { network } = refusingNetwork();
    const { document, facts, modelCalls, dependencies } = harness({ network, documentFamily: 'T2', pages: SYNTHETIC_T2_PAGES, companyId: COMPANY_ID });
    assert.equal(await extractDocument('document-1', 'extract-runone', dependencies), 'failed');
    assert.equal(modelCalls.length, 1);
    assert.equal(facts.length, 0);
    assert.equal(document.status, 'FAILED');
  });

  // #1042: a fake gate, refusing the one send with the reason in the gate's own words
  const refusedBy = (reason: string) => {
    const ran = returnHarness();
    ran.dependencies.callModel = async () => {
      ran.modelCalls.push(1);
      throw new SinGateRefusedError(reason);
    };
    return { ...ran, run: async () => ({ outcome: await extractDocument('document-1', 'extract-runone', ran.dependencies), summary: JSON.parse(ran.lines[ran.lines.length - 1]) }) };
  };
  const SCHEDULE_REFUSED = 'Pages 3 and 4 may show a SIN, so they were not sent to the AI reader; any value read from them is held for you to check.';
  for (const [rule, reason] of [['unmasked_sin', 'a SIN remained'], ['uncleared_page', 'a page the redactor did not clear']]) {
    it(`${rule}: the refused schedule costs only its own pages: the lines stored, one held note naming them, READY`, async () => {
      const { document, facts, modelCalls, run } = refusedBy(reason);
      const { outcome, summary } = await run();
      assert.equal(outcome, 'ready');
      assert.equal(document.status, 'READY');
      assert.equal(document.failureReason, null);
      assert.equal(modelCalls.length, 1);
      const lines = facts.filter((fact) => fact.fieldName.startsWith('t2_schedule_50.line_'));
      assert.deepEqual(lines.map(({ fieldName, extractedValue, pageNumber, partyIndex }) => ({ fieldName, extractedValue, pageNumber, partyIndex })), SYNTHETIC_T2_ROW_EXPECTED);
      assert.equal(facts.some((fact) => fact.partyIndex !== undefined), false);
      const notes = facts.filter((fact) => fact.fieldName === `t2_schedule_50.${PAGE_NOT_READ}`);
      assert.deepEqual(notes.map(({ fieldLabel, extractedValue, pageNumber, holdReason }) => ({ fieldLabel, extractedValue, pageNumber, holdReason })), [
        { fieldLabel: 'Pages 3 and 4', extractedValue: '', pageNumber: 3, holdReason: SCHEDULE_REFUSED },
      ]);
      // the AI's own fields there carry the same note, never "didn't finish"; nothing on those pages is clean
      assert.equal(facts.some((fact) => fact.holdReason === AI_MISSING_HOLD), false);
      assert.deepEqual(facts.filter((fact) => [3, 4].includes(fact.pageNumber) && !isHeld(fact)), []);
      assert.ok(facts.filter((fact) => fact.holdReason === SCHEDULE_REFUSED).length > 1);
      assert.equal(summary.gateRule, rule);
      assert.equal(summary.gateRefusedSends, 1);
      assert.deepEqual(summary.aiFailed, { gateRefused: 1 });
      // no nine-digit run in any word stored or logged
      assert.doesNotMatch(JSON.stringify(facts.map(({ fieldName, fieldLabel, extractedValue, holdReason }) => [fieldName, fieldLabel, extractedValue, holdReason])), /\d{9}/);
      assert.doesNotMatch(JSON.stringify(summary), /\d{9}/);
    });
  }

  it('forbidden_model: a refusal of how the run is set up still fails the whole document, storing nothing', async () => {
    const { document, facts, run } = refusedBy('a model not on the list');
    const { outcome, summary } = await run();
    assert.equal(outcome, 'failed');
    assert.equal(document.status, 'FAILED');
    assert.equal(facts.length, 0);
    assert.equal(summary.gateRule, 'forbidden_model');
    assert.equal(summary.gateRefusedSends, undefined);
  });

  it('names one refused page alone, and no digit in the note but the page numbers', () => {
    assert.equal(sinRefusedHold([7]), 'Page 7 may show a SIN, so it was not sent to the AI reader; any value read from it is held for you to check.');
    assert.equal(sinRefusedHold([2, 3, 9]), 'Pages 2, 3 and 9 may show a SIN, so they were not sent to the AI reader; any value read from them is held for you to check.');
    assert.deepEqual(sinRefusedHold([2, 3, 9]).match(/\d+/g), ['2', '3', '9']);
  });

  it('stores no line when the Schedule 50 call waits for budget', async () => {
    const { document, facts, modelCalls, dependencies } = harness({
      environment: { [EXTRACT_MODEL_VARIABLE]: 'mistral-small-latest' },
      documentFamily: 'T2',
      pages: SYNTHETIC_T2_PAGES,
      companyId: COMPANY_ID,
    });
    assert.equal(await extractDocument('document-1', 'extract-runone', dependencies), 'waiting_for_budget');
    // no price set: it waits before the call, its lines already read and then let go
    assert.equal(modelCalls.length, 0);
    assert.equal(facts.length, 0);
    assert.equal(document.status, 'WAITING_FOR_BUDGET');
  });

  // CR-1 B1 on #655: a made-up SIN split over two schedule pages with a page between them that is
  // not sent. Each page, and the whole return, shows no SIN; the request joins the two.
  const scheduleEndingWith = (pageNumber: number, tail: string[]) =>
    t2Page(pageNumber, [
      { line: 'l1', words: ['Schedule', '50', 'Shareholder', 'information'] },
      { line: 'l2', words: ['Name', 'of', 'shareholder', '100', '200', '300', '350', '400', '500'] },
      { line: 'l3', words: ['1', 'Avery', 'Testcase', ...tail] },
    ]);
  // no number line next to the head word, read in either order: "046 454 286" passes the SIN rule
  const scheduleStartingWith = (pageNumber: number, head: string) =>
    t2Page(pageNumber, [
      { line: 'l1', words: [head, 'Schedule', '50', '100', '200', '300', '350', '400', '500'] },
      { line: 'l2', words: ['Continued'] },
    ]);
  const NOTES = t2Page(2, [{ line: 'l1', words: ['Notes', 'to', 'the', 'return'] }]);

  it('sends nothing when the schedule pages it joins show a SIN the whole return did not', async () => {
    const pages = [scheduleEndingWith(1, ['046', '454']), NOTES, scheduleStartingWith(3, '286')];
    assert.deepEqual(schedulePages(pages).map((page) => page.pageNumber), [1, 3]);
    assert.equal(wordsShowSin(documentWords(pages) as NonNullable<ReturnType<typeof documentWords>>), false);
    let sent = 0;
    const network: Network = async () => {
      sent += 1;
      return { status: 500, text: async () => '{}' };
    };
    const { document, facts, modelCalls, dependencies } = harness({ network, documentFamily: 'T2', pages, companyId: COMPANY_ID });
    assert.equal(await extractDocument('document-1', 'extract-runone', dependencies), 'failed');
    assert.equal(modelCalls.length, 0);
    assert.equal(sent, 0);
    assert.equal(facts.length, 0);
    assert.equal(document.failureReason, EXTRACT_SENTENCES.sinShown);
  });

  it('sends nothing for the same split when the reader stored the pages’ lines bottom first', async () => {
    const pages = [storedBottomFirst(scheduleEndingWith(1, ['046', '454'])), NOTES, storedBottomFirst(scheduleStartingWith(3, '286'))];
    assert.deepEqual(schedulePages(pages).map((page) => page.pageNumber), [1, 3]);
    const { document, facts, modelCalls, dependencies } = harness({ documentFamily: 'T2', pages, companyId: COMPANY_ID });
    assert.equal(await extractDocument('document-1', 'extract-runone', dependencies), 'failed');
    assert.equal(modelCalls.length, 0);
    assert.equal(facts.length, 0);
    assert.equal(document.failureReason, EXTRACT_SENTENCES.sinShown);
  });

  it('control: the same digits on pages printed next to each other are caught by the whole-return check', async () => {
    const pages = [scheduleEndingWith(1, ['046', '454']), scheduleStartingWith(2, '286')];
    assert.equal(wordsShowSin(documentWords(pages) as NonNullable<ReturnType<typeof documentWords>>), true);
    const { document, modelCalls, dependencies } = harness({ documentFamily: 'T2', pages, companyId: COMPANY_ID });
    assert.equal(await extractDocument('document-1', 'extract-runone', dependencies), 'failed');
    assert.equal(modelCalls.length, 0);
    assert.equal(document.failureReason, EXTRACT_SENTENCES.sinShown);
  });

  it('logs counts and codes only: no value, word or name', async () => {
    const { lines, dependencies } = returnHarness();
    await extractDocument('document-1', 'extract-runone', dependencies);
    const logged = lines.join('\n');
    for (const text of ['document-1', COMPANY_ID, PERSON_ID, 'Maple', 'Avery', 'Birch', '123456782', '987654321', '60.000', 'Schedule']) {
      assert.equal(logged.includes(text), false, text);
    }
    const summary = JSON.parse(lines[lines.length - 1]);
    assert.equal(summary.facts, SYNTHETIC_T2_EXPECTED.length + SYNTHETIC_T2_ROW_EXPECTED.length);
    assert.deepEqual(summary.rows, { read: 1, checklist: 0, emptyBoxes: 0, summaryDuplicates: 0, blankColumns: 0, sinShown: 0, namesReadTwice: 0, yearEnd: 'model' });
    assert.equal(summary.pages, 5);
    assert.equal(summary.pagesSent, 2);
    assert.equal(summary.dropped.total, 0);
    assert.equal(summary.notPrinted, 6);
  });
});

// main's test_t2_rows.py, "through the extract step" (rule 9), with Schedule 50's answer made here:
// every field empty but its tax year end, and no holder
describe('reading a T2: the return’s own tax year end beside Schedule 50’s (rule 9)', () => {
  const taxYearPage = (end: string) => placedPage(1, ['T2 Corporation Income Tax Return', `To which tax year does this return apply? 060 2025 01 01 061 ${end}`, 'T2 E (24)']);
  const schedulePage = (end: string | null) =>
    placedPage(2, ['Schedule 50 Shareholder information', `Tax year end ${end ?? '-'}`, 'Name of shareholder 100 200 300 350 400 500', 'Holder one 400 1,234']);
  const blank = { raw_text: '', word_ids: [] as string[], confidence: 0 };
  const answering = (end: string | null, schedule: PageWordsFile, parties: unknown[] = []): Network => {
    const sent = documentWords([schedule]);
    const word = sent?.words.find((candidate) => candidate.text === end);
    const answer = {
      legal_name: blank,
      business_number: blank,
      tax_year_end: word === undefined ? blank : { raw_text: end, word_ids: [word.id], confidence: 0.9 },
      parties,
    };
    return async () => ({ status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) }, finish_reason: 'stop' }] }) });
  };
  const run = async (printed: string, model: string | null) => {
    const schedule = schedulePage(model);
    const ran = harness({ network: answering(model, schedule), documentFamily: 'T2', pages: [taxYearPage(printed), schedule], companyId: COMPANY_ID });
    assert.equal(await extractDocument('document-1', 'extract-runone', ran.dependencies), 'ready');
    assert.equal(ran.modelCalls.length, 1);
    return ran;
  };

  for (const [name, model, value, page, hold] of [
    ['the rule alone', null, '2025-12-31', 1, null],
    ['both agreeing', '2025-12-31', '2025-12-31', 1, null],
    // adapted: main drops the null with conflict; here it is kept empty and held
    ['both disagreeing', '2024-12-31', '', 1, YEAR_END_HOLDS[CONFLICT]],
  ] as const) {
    it(`puts the rule’s tax year end in the model’s place: ${name}`, async () => {
      const { facts } = await run('2025 12 31', model);
      assert.deepEqual(
        facts.filter((fact) => fact.fieldName === YEAR_END).map(({ extractedValue, pageNumber, holdReason }) => [extractedValue, pageNumber, holdReason]),
        [[value, page, hold]],
      );
    });
  }

  it('holds the model’s date beside a printed 061 that does not read', async () => {
    const { facts } = await run('12/31/2025', '2025-12-31');
    assert.deepEqual(
      facts.filter((fact) => fact.fieldName === YEAR_END).map(({ extractedValue, pageNumber, holdReason }) => [extractedValue, pageNumber, holdReason]),
      [['2025-12-31', 2, YEAR_END_HOLDS[PRINTED_NOT_READ]]],
    );
  });

  // CR-2's N3 on #661: Schedule 50 printed, no holder kept, the return READY with its other values
  it('holds a note that no shareholder could be read when Schedule 50 gives none', async () => {
    const { facts, document } = await run('2025 12 31', null);
    assert.equal(document.status, 'READY');
    const notes = facts.filter((fact) => fact.fieldName === NO_PARTY_FIELD);
    assert.deepEqual(
      notes.map(({ extractedValue, pageNumber, holdReason, subject }) => [extractedValue, pageNumber, holdReason, subject]),
      [['', 2, NO_PARTY_HOLD, 'COMPANY']],
    );
    assert.ok(notes[0].boxWidth > 0 && notes[0].boxHeight > 0);
  });

  it('adds no note when a holder is kept, and none to a reading with nothing else kept', async () => {
    const schedule = schedulePage(null);
    const sent = documentWords([schedule]);
    const ids = (text: string) => sent?.words.filter((word) => word.text === text).map((word) => word.id) ?? [];
    const holder = {
      raw_name: { raw_text: 'Holder one', word_ids: [...ids('Holder'), ...ids('one')] },
      share_pct: { raw_text: '', word_ids: [] },
      share_class: '',
      business_number: { raw_text: '', word_ids: [] },
      confidence: 0.9,
    };
    const kept = harness({ network: answering(null, schedule, [holder]), documentFamily: 'T2', pages: [taxYearPage('2025 12 31'), schedule], companyId: COMPANY_ID });
    assert.equal(await extractDocument('document-1', 'extract-runone', kept.dependencies), 'ready');
    assert.ok(kept.facts.some((fact) => fact.partyIndex === 1));
    assert.equal(kept.facts.filter((fact) => fact.fieldName === NO_PARTY_FIELD).length, 0);
    // nothing kept at all: still main's FAILED, never READY on a note alone
    const empty = harness({ network: answering(null, schedule), documentFamily: 'T2', pages: [schedule], companyId: COMPANY_ID });
    assert.equal(await extractDocument('document-1', 'extract-runone', empty.dependencies), 'failed');
    assert.equal(empty.document.failureReason, EXTRACT_SENTENCES.noValues);
    // #818: a dropped field's held note is no value either: still FAILED, with no party note
    const answer = { legal_name: { raw_text: 'Holder one', word_ids: ['w999'], confidence: 0.9 }, business_number: blank, tax_year_end: blank, parties: [] };
    const dropped = harness({
      network: async () => ({ status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) }, finish_reason: 'stop' }] }) }),
      documentFamily: 'T2',
      pages: [schedule],
      companyId: COMPANY_ID,
    });
    assert.equal(await extractDocument('document-1', 'extract-runone', dropped.dependencies), 'failed');
    assert.equal(dropped.document.failureReason, EXTRACT_SENTENCES.noValues);
    assert.equal(dropped.facts.length, 0);
  });

  // rule 8 through #620: a printed year is the value's own, a column in words follows the document's
  it('files each line’s year by its column, and stores no column', async () => {
    const X = [0.55, 0.7];
    const table = (pageNumber: number, header: [string, string], footer: string, left: string, amounts: [string, string]) =>
      placedPage(pageNumber, [
        [...flowLine('Description GIFI'), [X[0], header[0]], [X[1], header[1]]] as const,
        [...flowLine(left), [X[0], amounts[0]], [X[1], amounts[1]]] as const,
        footer,
      ]);
    const pages = [
      taxYearPage('2025 12 31'),
      table(2, ['2025', '2024'], 'T2 SCH 125 E (24)', 'Trade sales 8000', ['100', '90']),
      placedPage(3, [
        [...flowLine('Amounts'), [X[0], 'Current'], [X[0] + 0.05, 'year'], [X[1], 'Previous'], [X[1] + 0.055, 'year']],
        [...flowLine('Net income 300'), [X[0], '52000'], [X[1], '48000']],
        'T2 SCH 1 E (24)',
      ]),
    ];
    const ran = harness({ documentFamily: 'T2', pages, companyId: COMPANY_ID });
    assert.equal(await extractDocument('document-1', 'extract-runone', ran.dependencies), 'ready');
    assert.equal(ran.modelCalls.length, 0);
    assert.deepEqual(
      ran.facts.map(({ extractedValue, valueYear, valueYearBasis }) => [extractedValue, valueYear, valueYearBasis]),
      [
        ['2025-12-31', null, 'DOCUMENT'],
        ['100.00', 2025, 'OWN'],
        ['90.00', 2024, 'OWN'],
        ['52000.00', null, 'DOCUMENT'],
        ['48000.00', null, 'PRIOR_YEAR'],
      ],
    );
    for (const fact of ran.facts) assert.equal('column' in fact, false, fact.fieldName);
  });

  // #1047: both years read null until the document's year is approved, so last year's equal amount
  // was dropped as a copy of this year's
  it('stores last year’s amount that equals this year’s beside it', async () => {
    const X = [0.55, 0.7];
    const pages = [
      taxYearPage('2025 12 31'),
      placedPage(2, [
        [...flowLine('Amounts'), [X[0], 'Current'], [X[0] + 0.05, 'year'], [X[1], 'Previous'], [X[1] + 0.055, 'year']],
        [...flowLine('Net income 300'), [X[0], '52000'], [X[1], '52000']],
        'T2 SCH 1 E (24)',
      ]),
    ];
    const ran = harness({ documentFamily: 'T2', pages, companyId: COMPANY_ID });
    assert.equal(await extractDocument('document-1', 'extract-runone', ran.dependencies), 'ready');
    assert.deepEqual(
      ran.facts.filter((fact) => fact.pageNumber === 2).map(({ extractedValue, valueYear, valueYearBasis }) => [extractedValue, valueYear, valueYearBasis]),
      [
        ['52000.00', null, 'DOCUMENT'],
        ['52000.00', null, 'PRIOR_YEAR'],
      ],
    );
  });

  // #1047: a held amount whose column wasn't placed takes no year, so approving the return's year
  // can't give it one
  it('gives no year basis to an amount held because its page’s columns aren’t placed', async () => {
    const pages = [taxYearPage('2025 12 31'), placedPage(2, ['Trade sales 8000 100 90', 'T2 SCH 125 E (24)'])];
    const ran = harness({ documentFamily: 'T2', pages, companyId: COMPANY_ID });
    assert.equal(await extractDocument('document-1', 'extract-runone', ran.dependencies), 'ready');
    const page = ran.facts.filter((fact) => fact.pageNumber === 2);
    assert.ok(page.length > 0);
    for (const fact of page) {
      assert.equal(fact.holdReason, ROW_HOLDS[COLUMNS_NOT_TRUSTED], fact.fieldName);
      assert.equal(fact.valueYearBasis, null, fact.fieldName);
    }
  });

  // main's test_t2_summary_split.py, through the extract step (rule 11; #651, ruling 62): a summary
  // row a form page prints too is no fact, only a count; any other is held. And rule 7: a checklist
  // entry is a fact, its text as printed.
  it('stores no summary duplicate, holds a summary-only line, and keeps a checklist entry', async () => {
    const pages = [
      taxYearPage('2025 12 31'),
      placedPage(2, [
        'Net income 300 52000',
        [...flowLine('Attachments Schedule'), [0.875, 'Yes']],
        [...flowLine('Related corporations'), [0.857, '150'], [0.91, '9']],
        'T2 E (24)',
      ]),
      placedPage(3, ['T2 summary', 'Net income 300 52000', 'Other 999 7']),
    ];
    const ran = harness({ documentFamily: 'T2', pages, companyId: COMPANY_ID });
    assert.equal(await extractDocument('document-1', 'extract-runone', ran.dependencies), 'ready');
    assert.equal(ran.modelCalls.length, 0);
    assert.deepEqual(
      ran.facts.map(({ fieldName, extractedValue, pageNumber, holdReason }) => [fieldName, extractedValue, pageNumber, holdReason]),
      [
        ['t2_schedule_50.tax_year_end', '2025-12-31', 1, null],
        ['t2_schedule_50.t2_line_300', '52000.00', 2, null],
        // #1143 (11-21): the question's line is held, its schedule entry still counted
        ['t2_schedule_50.t2_line_150', '', 2, ROW_HOLDS[NOT_AN_ANSWER]],
        ['t2_schedule_50.line_999', '7.00', 3, ROW_HOLDS[SUMMARY_ONLY]],
      ],
    );
    const summary = JSON.parse(ran.lines[ran.lines.length - 1]);
    assert.equal(summary.rows.summaryDuplicates, 1);
    assert.equal(summary.rows.checklist, 1);
  });
});

// #650: who reads a T1's lines (WEALFLOW_T1_LINES). One synthetic return: page 1 its own lines, page
// 3 a two-year comparison. Neither prints a CRA form number. The model reads page 1's 15000 and 23600, the 10100 printed as a box
// (the rules read its dollars and hold them: its far cents could be a row number, #818), and on page 3 the first amount after each
// code, last year's, as a model that knows no columns would. It leaves out 26000.
describe('reading a T1’s lines by the AI, the rules, or both (WEALFLOW_T1_LINES)', () => {
  const COLUMNS = [0.62, 0.8];
  const compared = (label: string, code: string, prior: string, current: string): PlacedLine => [
    ...flowLine(label),
    [0.4, code],
    [COLUMNS[0], prior],
    [COLUMNS[1], current],
  ];
  const pages = [
    placedPage(1, [
      '2025 Income Tax and Benefit Return',
      'Total income 15000 53,380.00',
      'Net income 23600 50,000.00',
      'Taxable income 26000 45,000.00',
      'Employment income 10100 63,234 56',
    ]),
    placedPage(3, [
      'Two-year comparison',
      [...flowLine('Line Description'), [COLUMNS[0], '2024'], [COLUMNS[1], '2025']],
      compared('Total income', '15000', '48,000.00', '53,380.00'),
      compared('Net federal tax', '42000', '6,705.00', '7,129.00'),
    ]),
  ];
  const all = documentWords(pages);
  const id = (pageNumber: number, text: string): string => {
    const word = all?.words.find((candidate) => candidate.pageNumber === pageNumber && candidate.text === text);
    assert.ok(word !== undefined, text);
    return word.id;
  };
  const blank = { raw_text: '', word_ids: [] as string[], confidence: 0 };
  const line = (pageNumber: number, code: string, amount: string) => ({
    line_code: code,
    code_word_ids: [id(pageNumber, code)],
    amount_raw_text: amount,
    amount_word_ids: amount.split(' ').map((part) => id(pageNumber, part)),
    confidence: 0.9,
  });
  const answer = () => ({
    tax_year: { raw_text: '2025', word_ids: [id(1, '2025')], confidence: 0.95 },
    first_name: blank,
    last_name: blank,
    date_of_birth: blank,
    email: blank,
    lines: [
      line(1, '15000', '53,380.00'),
      line(1, '23600', '50,000.00'),
      line(1, '10100', '63,234 56'),
      line(3, '15000', '48,000.00'),
      line(3, '42000', '6,705.00'),
    ],
  });
  const network: Network = async () => ({
    status: 200,
    text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer()) }, finish_reason: 'stop' }] }),
  });
  const T1_ROWS = SCHEMA_PACK.T1 as { rows: NonNullable<(typeof SCHEMA_PACK.T1)['rows']> };
  const harnessFor = (mode: string | undefined, onPages: PageWordsFile[] = pages) =>
    harness({ network, pages: onPages, environment: { ...ENVIRONMENT, ...(mode === undefined ? {} : { [T1_LINES_VARIABLE]: mode }) } });
  // a rule reader that fails, its message full of the page's words
  const RULES_FAULT = new RangeError('line 15000 reads 53,380.00 Total income');
  const failingRows = () => {
    throw RULES_FAULT;
  };
  const run = async (mode: string | undefined, onPages: PageWordsFile[] = pages, rowsFail = false) => {
    const rows = rowsFail ? mock.method(T1_ROWS, 'rows', failingRows) : mock.method(T1_ROWS, 'rows');
    try {
      const ran = harnessFor(mode, onPages);
      const outcome = await extractDocument('document-1', 'extract-runone', ran.dependencies);
      return { ...ran, outcome, rowsRead: rows.mock.callCount(), summary: JSON.parse(ran.lines[ran.lines.length - 1]) };
    } finally {
      rows.mock.restore();
    }
  };
  // const AI_FACTS = [
  //   ['t1.tax_year', '2025'],
  //   ['t1.line_15000_total_income', '53380.00'],
  //   ['t1.line_23600_net_income', '50000.00'],
  //   ['t1.line_10100_employment_income', '63234.56'],
  //   ['t1.line_15000_total_income', '48000.00'],
  //   ['t1.line_42000_net_federal_tax', '6705.00'],
  // ];
  // #1212 review r3 P1-1: what the model read in page 3's 2024 column is last year's: held, and named
  // as that page's copy, never stored as this return's line
  const LAST_YEAR = otherYearHold('other', 2024);
  const AI_FACTS: [string, string, string | null][] = [
    ['t1.tax_year', '2025', null],
    ['t1.line_15000_total_income', '53380.00', null],
    ['t1.line_23600_net_income', '50000.00', null],
    ['t1.line_10100_employment_income', '63234.56', null],
    ['t1.line_15000_total_income.on_other_page', '48000.00', LAST_YEAR],
    ['t1.line_42000_net_federal_tax.on_other_page', '6705.00', LAST_YEAR],
  ];
  // the lines page 1 prints with an amount the rules read clean
  const ON_PAGE_1 = ['15000', '23600', '26000'];
  // #818: the answer leaves the name and date of birth blank, which a T1 always prints: each is held
  // as not found, after the model's facts. The email may be left out, so it is no fact.
  const NOT_FOUND = ['t1.first_name', 't1.last_name', 't1.date_of_birth'].map((fieldName) => [fieldName, '', NOT_FOUND_HOLD]);
  // #843: the model leaves out page 1's 26000 and this year's 42000 on page 3: one note names both
  // pages. Neither page prints a CRA form number, so no page is let off (#863).
  const AI_MISSED = [['t1.amounts_not_read', '', amountsNotReadHold([1, 3], 2)]];
  const SYNTHETIC = ['15000', '23600', '26000', '10100', '42000', '53380', '53,380', '50000', '45000', '63234', '63,234', '48000', '6705', '7129', '7,129', 'Total', 'income'];

  it('ai, the default, and any other value: the model’s lines alone, the rules never run', async () => {
    for (const mode of [undefined, 'ai', 'both', 'RULES ']) {
      const ran = await run(mode);
      assert.equal(ran.outcome, 'ready', mode);
      assert.equal(ran.rowsRead, mode === 'RULES ' ? 1 : 0, mode);
      if (mode === 'RULES ') continue;
      assert.deepEqual(
        ran.facts.map(({ fieldName, extractedValue, holdReason }) => [fieldName, extractedValue, holdReason]),
        // [...AI_FACTS.map(([name, value]) => [name, value, null]), ...NOT_FOUND, ...AI_MISSED],
        [...AI_FACTS, ...NOT_FOUND, ...AI_MISSED],
        mode,
      );
      assert.deepEqual(ran.summary.printedAmounts.missedOnPages, { 1: 1, 3: 1 }, mode);
      assert.deepEqual(ran.summary.printedAmounts.offReturnOnPages, {}, mode);
      assert.equal('t1Lines' in ran.summary, false, mode);
      assert.equal('rows' in ran.summary, false, mode);
    }
  });

  // #1071: a page beyond the return, read by its page kind whichever way the lines are read
  const BEYOND = placedPage(5, ['RRSP deduction limit statement', 'RRSP deduction limit for 2026 19,440', 'Unused RRSP contributions for 2025 1,500']);
  const pageKindFacts = (facts: readonly FactRow[]) =>
    facts.filter((fact) => fact.sourceMethod === T1_PAGE_SOURCE).map(({ fieldName, extractedValue, holdReason, pageNumber }) => [fieldName, extractedValue, holdReason, pageNumber]);

  it('page kinds: stored and counted in ai, rules and compare', async () => {
    for (const mode of ['ai', 'rules', 'compare']) {
      const ran = await run(mode, [...pages, BEYOND]);
      assert.equal(ran.outcome, 'ready', mode);
      assert.deepEqual(
        pageKindFacts(ran.facts),
        [
          ['t1.rrsp_limit.deduction_limit', '19440.00', null, 5],
          ['t1.rrsp_limit.unused_contributions', '1500.00', null, 5],
        ],
        mode,
      );
      assert.deepEqual(ran.summary.pageKinds, { rrsp_limit: { pages: 1, kept: 2, blank: 0, held: 0, notFound: 8 } }, mode);
    }
    assert.equal('pageKinds' in (await run('ai')).summary, false);
  });

  it('page kinds: an error never stops the run, and only its class is logged', async () => {
    const T1_KINDS = SCHEMA_PACK.T1 as { pageKinds: NonNullable<(typeof SCHEMA_PACK.T1)['pageKinds']> };
    const kinds = mock.method(T1_KINDS, 'pageKinds', () => {
      throw new RangeError('RRSP deduction limit for 2026 19,440');
    });
    try {
      const ran = await run('ai', [...pages, BEYOND]);
      assert.equal(ran.outcome, 'ready');
      assert.equal(kinds.mock.callCount(), 1);
      assert.deepEqual(pageKindFacts(ran.facts), []);
      assert.deepEqual(ran.summary.pageKinds, { failed: 'RangeError' });
    } finally {
      kinds.mock.restore();
    }
  });

  it('page kinds: a value read from a page the gate refused is held, never clean', async () => {
    const ran = harnessFor('ai', [...pages, BEYOND]);
    const send = ran.dependencies.callModel;
    const refused: string[] = [];
    ran.dependencies.callModel = async (request) => {
      if (!request.documentBlock.includes('[page 5]')) return send(request);
      refused.push(request.documentBlock);
      throw new SinGateRefusedError('a SIN remained');
    };
    await extractDocument('document-1', 'extract-runone', ran.dependencies);
    assert.equal(refused.length, 1);
    const read = ran.facts.filter((fact) => fact.sourceMethod === T1_PAGE_SOURCE);
    assert.deepEqual(read.map((fact) => [fact.fieldName, fact.extractedValue]), [
      ['t1.rrsp_limit.deduction_limit', '19440.00'],
      ['t1.rrsp_limit.unused_contributions', '1500.00'],
    ]);
    for (const fact of read) assert.match(String(fact.holdReason), /may show a SIN/, fact.fieldName);
  });

  it('rules: the model’s header, the rules’ lines, each filed by its column’s year', async () => {
    const ran = await run('rules');
    assert.equal(ran.outcome, 'ready');
    assert.equal(ran.modelCalls.length, 1);
    assert.equal(ran.rowsRead, 1);
    assert.deepEqual(
      ran.facts.map(({ fieldName, extractedValue, holdReason, valueYear, valueYearBasis }) => [fieldName, extractedValue, holdReason, valueYear, valueYearBasis]),
      [
        ['t1.tax_year', '2025', null, null, 'DOCUMENT'],
        ...NOT_FOUND.map((note) => [...note, null, 'DOCUMENT']),
        // the return's own lines: the document's year, unapproved yet
        ['t1.line_15000_total_income', '53380.00', null, null, 'DOCUMENT'],
        ['t1.line_23600_net_income', '50000.00', null, null, 'DOCUMENT'],
        ['t1.line_26000_taxable_income', '45000.00', null, null, 'DOCUMENT'],
        // #818: the dollars of a box whose cents can't be told from a row number: held, never ".56" guessed
        ['t1.line_10100_employment_income', '63234.00', CENTS_MISSING_HOLD, null, 'DOCUMENT'],
        // last year's under its printed year; this year's twin of 15000 is no fact
        ['t1.line_15000_total_income', '48000.00', null, 2024, 'OWN'],
        ['t1.line_42000_net_federal_tax', '6705.00', null, 2024, 'OWN'],
        // #818: only the two-year page prints this year's 42000; its column header tells the year
        ['t1.line_42000_net_federal_tax', '7129.00', null, 2025, 'OWN'],
      ],
    );
    for (const fact of ran.facts) assert.equal('column' in fact, false, fact.fieldName);
    // the AI is asked for the single fields only, from the return's first page (no page prints
    // "Identification" here): the two-year page is never sent, so its lines are the rules' alone
    assert.deepEqual(ran.blocks.map((block) => block.match(/\[page \d+\]/g)), [['[page 1]']]);
    assert.deepEqual(ran.summary.t1Lines, { mode: 'rules', agreed: 2, disagreed: 1, onlyRules: 2, onlyAi: 0, aiHeld: 0, rulesHeld: 1, rulesEarlierYear: 2, rulesSinShown: 0 });
    // #843: the tax year and five amounts read (page 3 repeats 15000's), 10100's dollars and far cents
    // held, last year's two, six codes and the columns' two years: none missed
    assert.equal(ran.summary.printedAmounts.line, '18 amounts printed: 6 read, 2 for you to check, 2 for another year, 8 not values, 0 in the form’s own text, 0 missed on numbered lines, 0 scratch math not read, 0 off the return’s pages');
  });

  it('compare: the model’s lines as today, and the rules’ only where the two differ, held and named', async () => {
    const ran = await run('compare');
    assert.equal(ran.outcome, 'ready');
    assert.equal(ran.modelCalls.length, 1);
    assert.equal(ran.rowsRead, 1);
    const rules = (name: string) => `${name}_${READ_BY_RULES}`;
    assert.deepEqual(ran.facts.map(({ fieldName, extractedValue, holdReason }) => [fieldName, extractedValue, holdReason]), [
      // ...AI_FACTS.map(([fieldName, value]) => [fieldName, value, null]),
      ...AI_FACTS,
      ...NOT_FOUND,
      // 15000: the model read last year's amount too; 26000: the model left it out; 42000: the model
      // read last year's as this year's. 23600 agrees, so it is stored once, the model's.
      [rules('t1.line_15000_total_income'), '53380.00', RULES_HOLDS.differs],
      [rules('t1.line_26000_taxable_income'), '45000.00', RULES_HOLDS.onlyRules],
      // #818: the box's dollars, held twice over: the model read cents the rules won't guess
      [rules('t1.line_10100_employment_income'), '63234.00', `${RULES_HOLDS.differs} ${CENTS_MISSING_HOLD}`],
      [rules('t1.line_42000_net_federal_tax'), '7129.00', RULES_HOLDS.differs],
    ]);
    // every rules' fact is held, so Approve all leaves it for the owner; Review names it "… read by the rules"
    const theirs = ran.facts.filter((fact) => fact.fieldName.endsWith(READ_BY_RULES));
    assert.equal(theirs.length, 4);
    for (const fact of theirs) assert.equal(isHeld(fact), true, fact.fieldName);
    // assert.deepEqual(ran.summary.t1Lines, { mode: 'compare', agreed: 1, disagreed: 3, onlyRules: 1, onlyAi: 0, aiHeld: 0, rulesHeld: 1, rulesEarlierYear: 2, rulesSinShown: 0 });
    // review r3 P1-1: the model's 15000 and 42000 each hold last year's amount, held
    assert.deepEqual(ran.summary.t1Lines, { mode: 'compare', agreed: 1, disagreed: 3, onlyRules: 1, onlyAi: 0, aiHeld: 2, rulesHeld: 1, rulesEarlierYear: 2, rulesSinShown: 0 });
  });

  // #818: the run's counts and each list line's outcome are kept on the document
  it('keeps the run’s counts and how each line of the list ended on the document: codes and counts, never a value', async () => {
    for (const mode of [undefined, 'compare', 'rules']) {
      const ran = harnessFor(mode);
      const stored: [string, string, string][] = [];
      const calls: string[] = [];
      ran.dependencies.storeReadingSummary = async (documentId, runId, summary) => {
        calls.push('summary');
        stored.push([documentId, runId, summary]);
      };
      const finishDocument = ran.dependencies.finishDocument;
      ran.dependencies.finishDocument = (...given) => {
        calls.push('finish');
        return finishDocument(...given);
      };
      assert.equal(await extractDocument('document-1', 'extract-runone', ran.dependencies), 'ready', mode);
      // once, before the finish lets the document go
      assert.deepEqual(calls, ['summary', 'finish'], mode);
      const [[documentId, runId, text]] = stored;
      assert.deepEqual([documentId, runId], ['document-1', 'extract-runone']);
      const kept = JSON.parse(text);
      // page 1 prints 15000, 23600 and 26000 with their amounts, and 10100 with dollars the rules
      // hold; #818: 42000 is printed only on the two-year summary, under its column's printed year
      assert.deepEqual(kept.lines.read, [...ON_PAGE_1, '42000'], mode);
      assert.deepEqual(kept.lines.held, ['10100'], mode);
      assert.equal(kept.lines.read.length + kept.lines.blank.length + kept.lines.held.length + kept.lines.notPrinted, kept.lines.listed);
      assert.equal(kept.outcome, 'ready');
      assert.equal(typeof kept.dropped.rowNumber, 'number');
      assert.equal('requestId' in kept || 'event' in kept, false);
      // no amount, word, name or id: of the document's own text only line codes are kept
      for (const value of ['53380', '53,380', '50000', '45000', '63234', '63,234', '48000', '6705', '7129', '7,129', 'Total', 'income', 'document-1', PERSON_ID, 'extract-runone']) {
        assert.equal(text.includes(value), false, `${mode} ${value}`);
      }
      assert.equal(/\bw[0-9]+\b/.test(text), false, mode);
      // the log keeps counts only, as before: no line code
      const logged = JSON.parse(ran.lines[ran.lines.length - 1]);
      assert.deepEqual(logged.lines, { listed: kept.lines.listed, read: 4, blank: kept.lines.blank.length, held: 1, notPrinted: kept.lines.notPrinted, offList: kept.lines.offList, offListHeld: kept.lines.offListHeld.length, offListBlank: kept.lines.offListBlank.length }, mode);
    }
  });

  // CR-1 on #829: the real run reads the page's second text from its words file, and both the rows
  // and the line outcomes use it. Each of the three breaks (the text dropped when the file is read,
  // not given to the rows, not given to the outcomes) fails one assertion here.
  it('rules: the words file’s second text reaches the rows and the line outcomes', async () => {
    // the second reading of page 1 shows two of its amounts, and 23600 with none
    // one printed line a line here: the SIN scan joins a line's digits
    const secondLines = [
      [
        'Total income 15000',
        '53,380.00',
      ].join(' '),
      'Net income 23600',
      'Taxable income 26000 45,000.00',
    ];
    const second = secondLines.join('\n');
    const withText = pages.map((page) => (page.pageNumber === 1 ? { ...page, text: second } : page));
    for (const [given, expected] of [
      [pages, { read: [...ON_PAGE_1, '42000'], netIncomeHold: null }],
      [
        withText,
        {
          read: [
            '15000',
            '26000',
            '42000',
          ],
          netIncomeHold: T1_ROW_HOLDS[NOT_CONFIRMED],
        },
      ],
    ] as const) {
      const ran = harnessFor('rules', [...given]);
      const stored: string[] = [];
      ran.dependencies.storeReadingSummary = async (_documentId, _runId, summary) => {
        stored.push(summary);
      };
      assert.equal(await extractDocument('document-1', 'extract-runone', ran.dependencies), 'ready');
      const netIncome = ran.facts.filter((fact) => fact.fieldName === 't1.line_23600_net_income');
      // the rows: an amount the second text doesn't show is held, never dropped
      assert.deepEqual(netIncome.map(({ extractedValue, holdReason }) => [extractedValue, holdReason]), [['50000.00', expected.netIncomeHold]]);
      // the line outcomes: the same line counted held, and the second reading's counts kept
      const kept = JSON.parse(stored[0]);
      assert.deepEqual(kept.lines.read, expected.read);
      assert.equal(kept.lines.held.includes('23600'), expected.netIncomeHold !== null);
      assert.equal('second' in kept.lines, expected.netIncomeHold !== null);
      // the second text is the page's words: none of it is written anywhere
      assert.equal(stored[0].includes('Net income'), false);
    }
  });

  // #818 item 3: with the return's own page known by its footer, the summary keeps which page
  // answered each line (codes and page numbers only), and the log counts them
  it('rules: the summary says which page answered each line', async () => {
    const footed = pages.map((page) =>
      page.pageNumber === 1
        ? placedPage(1, [
            '2025 Income Tax and Benefit Return',
            [
              'Total income 15000',
              '53,380.00',
            ].join(' '),
            'Net income 23600 50,000.00',
            'Taxable income 26000 45,000.00',
            'Employment income 10100 63,234 56',
            '5010-R E (25) Page 1 of 8',
          ])
        : page,
    );
    const ran = harnessFor('rules', footed);
    const stored: string[] = [];
    ran.dependencies.storeReadingSummary = async (_documentId, _runId, summary) => {
      stored.push(summary);
    };
    assert.equal(await extractDocument('document-1', 'extract-runone', ran.dependencies), 'ready');
    const kept = JSON.parse(stored[0]);
    const by = Object.fromEntries(kept.lines.answeredBy.map((one: { code: string; page: number; on: string }) => [one.code, [one.page, one.on]]));
    assert.deepEqual(by['15000'], [1, 'return']);
    assert.deepEqual(by['42000'], [3, 'other_page']);
    const logged = JSON.parse(ran.lines[ran.lines.length - 1]);
    assert.equal(logged.lines.answeredBy, kept.lines.answeredBy.length);
    // control: the same file with no footer keeps no answering page
    const plain = harnessFor('rules', pages);
    const plainStored: string[] = [];
    plain.dependencies.storeReadingSummary = async (_documentId, _runId, summary) => {
      plainStored.push(summary);
    };
    await extractDocument('document-1', 'extract-runone', plain.dependencies);
    assert.equal('answeredBy' in JSON.parse(plainStored[0]).lines, false);
  });

  // #866, check 2: a total that doesn't add up from its lines is held as the facts are stored, and
  // the run's summary and log carry the check's counts only
  it('holds a total that doesn’t add up from its lines, and logs the check’s counts', async () => {
    const withSubtotal = (total: string) =>
      pages.map((page) =>
        page.pageNumber === 1
          ? placedPage(1, [
              '2025 Income Tax and Benefit Return',
              'Workers benefits 14400 1,200.00',
              'Social assistance 14500 300.50',
              'Federal supplements 14600 45.25',
              `Benefits subtotal 14700 ${total}`,
              '5010-R E (25) Page 1 of 8',
            ])
          : page,
      );
    const sumsOf = async (mode: string, total: string) => {
      const ran = harnessFor(mode, withSubtotal(total));
      const stored: string[] = [];
      ran.dependencies.storeReadingSummary = async (_documentId, _runId, summary) => {
        stored.push(summary);
      };
      assert.equal(await extractDocument('document-1', 'extract-runone', ran.dependencies), 'ready');
      const logged = JSON.parse(ran.lines[ran.lines.length - 1]);
      assert.deepEqual(logged.sums, JSON.parse(stored[0]).sums);
      const subtotal = ran.facts.filter((fact) => fact.fieldName.startsWith('t1.line_14700'));
      return { sums: logged.sums, subtotal: subtotal.map((fact) => [fact.extractedValue, fact.holdReason]), held: ran.facts.filter((fact) => fact.holdReason?.includes('add up')).length };
    };
    const off = await sumsOf('rules', '1,545.76');
    assert.deepEqual([off.sums.version, off.sums.passed, off.sums.failed], ['read', 0, 1]);
    assert.deepEqual(off.subtotal, [['1545.76', 'Line 14700 doesn’t add up. It should be line 14400 plus line 14500 plus line 14600. Check these lines on the page.']]);
    assert.equal(off.held, 1);
    // control: the same page adding up holds nothing
    const right = await sumsOf('rules', '1,545.75');
    assert.deepEqual([right.sums.passed, right.sums.failed, right.held], [1, 0, 0]);
    assert.deepEqual(right.subtotal, [['1545.75', null]]);
    // the AI stored none of these lines, so the check has no stored total to judge: it doesn't run
    const ai = await sumsOf('ai', '1,545.76');
    assert.deepEqual([ai.sums.failed, ai.sums.passed, ai.held, ai.subtotal.length], [0, 0, 0, 0]);
    assert.equal(ai.sums.notRun.totalHeld >= 1, true);
  });

  // CR-2's G1 on #868: the check may only add a hold. One that throws leaves the run alive, stores
  // what was read, and logs its error's class alone: the message could carry the page's words.
  it('a sum check that throws leaves the run alive, and logs only the error’s class', async () => {
    const T1_SUMS = SCHEMA_PACK.T1 as { sumChecks: NonNullable<(typeof SCHEMA_PACK.T1)['sumChecks']> };
    const plain = await run('rules');
    const thrown = mock.method(T1_SUMS, 'sumChecks', failingRows);
    try {
      const ran = harnessFor('rules');
      const stored: string[] = [];
      ran.dependencies.storeReadingSummary = async (_documentId, _runId, summary) => {
        stored.push(summary);
      };
      assert.equal(await extractDocument('document-1', 'extract-runone', ran.dependencies), 'ready');
      assert.equal(thrown.mock.callCount(), 1);
      assert.deepEqual(JSON.parse(stored[0]).sums, { failed: 'RangeError' });
      assert.deepEqual(JSON.parse(ran.lines[ran.lines.length - 1]).sums, { failed: 'RangeError' });
      // the same facts as a run whose check didn't throw
      assert.deepEqual(
        ran.facts.map((fact) => [fact.fieldName, fact.extractedValue, fact.holdReason]),
        plain.facts.map((fact) => [fact.fieldName, fact.extractedValue, fact.holdReason]),
      );
      assert.equal(ran.facts.length > 0, true);
      for (const text of [RULES_FAULT.message, '53,380.00', 'Total income']) assert.equal(`${stored[0]}\n${ran.lines.join('\n')}`.includes(text), false, text);
    } finally {
      thrown.mock.restore();
    }
    // control: the check that doesn't throw logs its counts
    assert.equal(plain.summary.sums.version, 'none');
  });

  it('never fails a run because its summary could not be kept, and keeps none for a run that only waits', async () => {
    const failing = harnessFor('rules');
    failing.dependencies.storeReadingSummary = async () => {
      throw new Error('the field is not there yet');
    };
    assert.equal(await extractDocument('document-1', 'extract-runone', failing.dependencies), 'ready');
    assert.equal(failing.document.status, 'READY');
    assert.equal(failing.facts.length > 0, true);

    const without = harnessFor('rules');
    delete without.dependencies.storeReadingSummary;
    assert.equal(await extractDocument('document-1', 'extract-runone', without.dependencies), 'ready');

    // a run that only waits read nothing: the summary of the run before it stays
    const savedCap = process.env[MONTHLY_CAP_VARIABLE];
    process.env[MONTHLY_CAP_VARIABLE] = '0.0001';
    try {
      const waiting = harnessFor('rules');
      let kept = 0;
      waiting.dependencies.storeReadingSummary = async () => {
        kept += 1;
      };
      assert.equal(await extractDocument('document-1', 'extract-runone', waiting.dependencies), 'waiting_for_budget');
      assert.equal(kept, 0);
    } finally {
      if (savedCap === undefined) delete process.env[MONTHLY_CAP_VARIABLE];
      else process.env[MONTHLY_CAP_VARIABLE] = savedCap;
    }
  });

  // #691 CR-2 N1: the model's reading is paid for, so compare keeps it when the rules fail
  it('compare: keeps exactly the model’s reading when the rules fail, logging the fault’s class only', async () => {
    const ran = await run('compare', pages, true);
    assert.equal(ran.outcome, 'ready');
    assert.equal(ran.modelCalls.length, 1);
    assert.equal(ran.rowsRead, 1);
    assert.deepEqual(ran.facts.map(({ fieldName, extractedValue, holdReason }) => [fieldName, extractedValue, holdReason]), [
      // ...AI_FACTS.map(([fieldName, value]) => [fieldName, value, null]),
      ...AI_FACTS,
      ...NOT_FOUND,
      ...AI_MISSED,
    ]);
    const written = [...ran.lines, JSON.stringify(ran.finishes), JSON.stringify(ran.document)].join('\n');
    for (const text of [...SYNTHETIC, 'reads', RULES_FAULT.message]) assert.equal(written.includes(text), false, text);
    assert.deepEqual(ran.summary.t1Lines, { mode: 'compare', rulesFailed: true, error: 'RangeError' });
  });

  it('rules: fails the run when the rules fail, storing nothing', async () => {
    const rows = mock.method(T1_ROWS, 'rows', failingRows);
    try {
      const ran = harnessFor('rules');
      await assert.rejects(extractDocument('document-1', 'extract-runone', ran.dependencies), RULES_FAULT);
      assert.equal(ran.facts.length, 0);
      assert.equal(ran.document.status, 'FAILED');
      assert.equal(ran.document.failureReason, EXTRACT_SENTENCES.jobFailed);
    } finally {
      rows.mock.restore();
    }
  });

  it('logs counts only, and writes nothing of the lines on the document', async () => {
    for (const mode of ['rules', 'compare']) {
      const ran = await run(mode);
      const written = [...ran.lines, JSON.stringify(ran.finishes), JSON.stringify(ran.document)].join('\n');
      for (const text of [...SYNTHETIC, 'document-1', PERSON_ID, READ_BY_RULES]) assert.equal(written.includes(text), false, `${mode} ${text}`);
      // no word id
      assert.equal(/\bw[0-9]+\b/.test(written), false, mode);
      assert.deepEqual(Object.keys(ran.finishes[0]).sort(), ['failureReason', 'schemaPackVersion', 'status']);
    }
  });

  it('stores nothing and never reads a line by rules on a document still showing a SIN, in every mode', async () => {
    for (const mode of [undefined, 'ai', 'rules', 'compare']) {
      const ran = await run(mode, LEAKY_T1);
      assert.equal(ran.outcome, 'failed', mode);
      assert.equal(ran.document.failureReason, EXTRACT_SENTENCES.sinShown, mode);
      assert.equal(ran.facts.length, 0, mode);
      assert.equal(ran.modelCalls.length, 0, mode);
      assert.equal(ran.rowsRead, 0, mode);
    }
  });
});

// main's readers skip a word its page reader saw no ink for; the SIN checks still read it (#714)
describe('a word the page reader marked hidden', () => {
  const hideAll = (page: PageWordsFile): PageWordsFile => ({ ...page, words: page.words.map((word) => ({ ...word, hidden: true })) });
  const refusing: Network = async () => ({ status: 500, text: async () => '{}' });
  const sentBlock = async (pages: PageWordsFile[]) => {
    const { blocks, dependencies } = harness({ network: refusing, pages });
    await extractDocument('document-1', 'extract-runone', dependencies);
    assert.equal(blocks.length, 1);
    return blocks[0];
  };
  const withPhantom = (hidden: boolean): PageWordsFile[] => {
    const page = SYNTHETIC_T1_PAGES[1];
    return [SYNTHETIC_T1_PAGES[0], { ...page, words: [...page.words, { ...page.words[0], text: 'Phantom', boxX: 0.9, boxWidth: 0.05, hidden }] }];
  };

  it('never shows the model a hidden word', async () => {
    const plain = await sentBlock(SYNTHETIC_T1_PAGES);
    assert.equal(await sentBlock(withPhantom(true)), plain);
    // control: the same word, seen, is sent
    assert.match(await sentBlock(withPhantom(false)), /:Phantom/);
  });

  // a SIN printed over three words, with a fourth between the first two
  const splitSin = (between: { text: string; hidden: boolean }): PageWordsFile[] => {
    const leakyPage = LEAKY_T1[1];
    const [first, second] = leakyPage.words;
    const word = { ...first, ...between, boxX: (first.boxX + second.boxX) / 2, boxWidth: 0.01 };
    return [LEAKY_T1[0], { ...leakyPage, words: [first, word, ...leakyPage.words.slice(1)] }];
  };

  it('fails, sending nothing, when leaving a hidden word out joins a SIN', async () => {
    const { document, modelCalls, facts, dependencies } = harness({ network: refusing, pages: splitSin({ text: 'Note', hidden: true }) });
    assert.equal(await extractDocument('document-1', 'extract-runone', dependencies), 'failed');
    assert.equal(document.failureReason, EXTRACT_SENTENCES.sinShown);
    assert.equal(modelCalls.length, 0);
    assert.equal(facts.length, 0);
    // control: the word between, seen, keeps the pieces apart
    const seen = harness({ network: refusing, pages: splitSin({ text: 'Note', hidden: false }) });
    await extractDocument('document-1', 'extract-runone', seen.dependencies);
    assert.notEqual(seen.document.failureReason, EXTRACT_SENTENCES.sinShown);
    assert.equal(seen.modelCalls.length, 1);
  });

  it('fails, sending nothing, on a SIN in hidden words', async () => {
    const [shown, leakyPage] = LEAKY_T1;
    const { document, modelCalls, dependencies } = harness({ network: refusing, pages: [shown, hideAll(leakyPage)] });
    assert.equal(await extractDocument('document-1', 'extract-runone', dependencies), 'failed');
    assert.equal(document.failureReason, EXTRACT_SENTENCES.sinShown);
    assert.equal(modelCalls.length, 0);
  });

  const t2Run = (pages: PageWordsFile[]) => harness({ network: refusing, documentFamily: 'T2', pages, companyId: COMPANY_ID });

  it('sends no hidden Schedule 50 page, and reads the lines alone', async () => {
    const [jacket, codes, schedule, , other] = SYNTHETIC_T2_PAGES;
    const ran = t2Run([jacket, codes, hideAll(schedule), other]);
    assert.equal(await extractDocument('document-1', 'extract-runone', ran.dependencies), 'ready');
    assert.equal(ran.modelCalls.length, 0);
    assert.deepEqual(
      ran.facts.map(({ fieldName, extractedValue, pageNumber, partyIndex }) => ({ fieldName, extractedValue, pageNumber, partyIndex })),
      SYNTHETIC_T2_ROW_EXPECTED,
    );
    // control: the same page, seen, is sent
    const seen = t2Run([jacket, codes, schedule, other]);
    await extractDocument('document-1', 'extract-runone', seen.dependencies);
    assert.equal(seen.modelCalls.length, 1);
  });

  it('reads no line from hidden words', async () => {
    const [jacket, codes, other] = T2_WITHOUT_SCHEDULE_50;
    const ran = t2Run([jacket, codes, hideAll(other)]);
    assert.equal(await extractDocument('document-1', 'extract-runone', ran.dependencies), 'failed');
    assert.equal(ran.document.failureReason, EXTRACT_SENTENCES.noValues);
    assert.equal(ran.facts.length, 0);
    assert.equal(ran.modelCalls.length, 0);
  });

  // CR-2 K13: the model call is paid, and a document nobody can read has nothing to send
  for (const [documentFamily, pages] of [
    ['T1', SYNTHETIC_T1_PAGES],
    ['NOA', SYNTHETIC_NOA_PAGES],
  ] as const) {
    it(`makes no call for a ${documentFamily} whose every word is hidden`, async (context) => {
      // nothing here reaches Mistral: the stub answers 500 to every request, and the real fetch throws
      const realFetch = context.mock.method(globalThis, 'fetch', async () => {
        throw new Error('no real network in this test');
      });
      let stubbed = 0;
      const network: Network = async () => {
        stubbed += 1;
        return { status: 500, text: async () => '{}' };
      };
      const ran = harness({ network, documentFamily, pages: pages.map(hideAll) });
      assert.equal(await extractDocument('document-1', 'extract-runone', ran.dependencies), 'failed');
      assert.equal(ran.document.failureReason, EXTRACT_SENTENCES.noValues);
      assert.equal(ran.modelCalls.length, 0);
      assert.equal(stubbed, 0);
      assert.equal(ran.facts.length, 0);
      // control: the same pages, seen, are sent, and only to the stub
      const seen = harness({ network, documentFamily, pages });
      await extractDocument('document-1', 'extract-runone', seen.dependencies);
      assert.equal(seen.modelCalls.length, 1);
      assert.ok(stubbed > 0);
      assert.equal(realFetch.mock.callCount(), 0);
    });
  }
});

// The owner, 13 Nov: a 100-page return must go through. Made-up words only, no real document.
describe('a long return: no length fails it', () => {
  const FILLER = 'Worksheet notes carried from the previous page for the advisor to read later on';
  const filler = (pageNumber: number) => placedPage(pageNumber, [`Page ${pageNumber} federal worksheet`, FILLER, FILLER, FILLER]);
  const LONG: PageWordsFile[] = Array.from({ length: 100 }, (_, index) => {
    const pageNumber = index + 1;
    if (pageNumber === 1) return placedPage(1, ['2025 Income Tax and Benefit Return', 'Step 1 Identification and other information', 'Total income 15000 61,240.00']);
    if (pageNumber === 50) return placedPage(50, ['Net income 23600 52,700.00', FILLER]);
    if (pageNumber === 100) return placedPage(100, ['Taxable income 26000 45,000.00', FILLER]);
    return filler(pageNumber);
  });
  const blank = { raw_text: '', word_ids: [] as string[], confidence: 0 };
  // a made-up model that reads what each request shows it: the year on the return's title, and
  // every "code amount" pair, by the ids in that request's own block
  const sentRows = (body: string): string[][] => {
    const block = (JSON.parse(body) as { messages: { content: string }[] }).messages[1].content;
    return block.split('\n').map((row) => row.split(' ').filter((part) => /^w\d+:/.test(part)));
  };
  const reading = (body: string) => {
    const rows = sentRows(body);
    const year = rows.find((row) => row.some((part) => part.endsWith(':Return')))?.find((part) => part.endsWith(':2025'));
    const lines = rows.flatMap((row) =>
      row.flatMap((part, index) => {
        const [codeId, code] = part.split(':');
        const next = row[index + 1];
        if (!/^\d{5}$/.test(code) || next === undefined) return [];
        const [amountId, amount] = next.split(':');
        return [{ line_code: code, code_word_ids: [codeId], amount_raw_text: amount, amount_word_ids: [amountId], confidence: 0.9 }];
      }),
    );
    return {
      tax_year: year === undefined ? blank : { raw_text: '2025', word_ids: [year.split(':')[0]], confidence: 0.95 },
      first_name: blank,
      last_name: blank,
      date_of_birth: blank,
      email: blank,
      lines,
    };
  };
  const reader = (fails: (body: string) => boolean = () => false): Network => async (_url, init) => {
    const body = String(init?.body);
    if (fails(body)) return { status: 500, text: async () => '{}' };
    return { status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify(reading(body)) }, finish_reason: 'stop' }] }) };
  };
  // the cap set so about ten of these pages fit a request: the same rule the run counts by
  const words = documentWords(LONG.slice(0, 10));
  assert.ok(words !== undefined);
  const CAP = estimateTokens(JSON.stringify(modelBody({ model: 'mistral-small-latest', family: SCHEMA_PACK.T1, documentBlock: documentBlock(words, 'qwertyasdfgh') })));
  const run = async (mode: string, network: Network) => {
    const ran = harness({ network, pages: LONG, environment: { ...ENVIRONMENT, [EXTRACT_MAX_INPUT_TOKENS_VARIABLE]: String(CAP), [T1_LINES_VARIABLE]: mode } });
    const outcome = await extractDocument('document-1', 'extract-runone', ran.dependencies);
    return { ...ran, outcome, summary: JSON.parse(ran.lines[ran.lines.length - 1]) };
  };
  const pagesIn = (block: string): number[] => [...block.matchAll(/\[page (\d+)\]/g)].map((match) => Number(match[1]));
  const values = (facts: FactRow[]) => facts.map(({ fieldName, extractedValue, holdReason }) => [fieldName, extractedValue, holdReason]);
  const notFound = (facts: FactRow[]) =>
    facts.filter((fact) => fact.holdReason === NOT_FOUND_HOLD).map(({ fieldName, extractedValue, pageNumber }) => [fieldName, extractedValue, pageNumber]);
  const NOT_FOUND_ON_PAGE_1 = ['t1.first_name', 't1.last_name', 't1.date_of_birth'].map((fieldName) => [fieldName, '', 1]);

  for (const mode of ['ai', 'compare']) {
    it(`${mode}: sends 100 pages as several requests under the cap, every page once, in order, and ends READY`, async () => {
      const ran = await run(mode, reader());
      assert.equal(ran.outcome, 'ready');
      assert.equal(ran.document.status, 'READY');
      assert.ok(ran.modelCalls.length >= 10, String(ran.modelCalls.length));
      assert.equal(ran.summary.groups, ran.modelCalls.length);
      assert.deepEqual(ran.blocks.flatMap(pagesIn), LONG.map((page) => page.pageNumber));
      for (const block of ran.blocks) {
        assert.ok(estimateTokens(JSON.stringify(modelBody({ model: 'mistral-small-latest', family: SCHEMA_PACK.T1, documentBlock: block }))) <= CAP);
      }
      // the lines of the first, middle and last page, each from its own request
      const read = values(ran.facts).filter(([fieldName]) => String(fieldName).startsWith('t1.line_'));
      assert.deepEqual(read, [
        ['t1.line_15000_total_income', '61240.00', null],
        ['t1.line_23600_net_income', '52700.00', null],
        ['t1.line_26000_taxable_income', '45000.00', null],
      ]);
      assert.deepEqual(values(ran.facts.filter((fact) => fact.fieldName === 't1.tax_year')), [['t1.tax_year', '2025', null]]);
      // #818: the blank name and date of birth held as not found, on the identification page
      assert.deepEqual(notFound(ran.facts), NOT_FOUND_ON_PAGE_1);
      assert.equal('aiFailed' in ran.summary, false);
    });
  }

  it('ai: a request that fails still fails the document, as one call did', async () => {
    const ran = await run('ai', reader((body) => body.includes('[page 50]')));
    assert.equal(ran.outcome, 'failed');
    assert.equal(ran.facts.length, 0);
  });

  it('compare: a request that fails costs only its pages’ AI reading; the rules read every page', async () => {
    const ran = await run('compare', reader((body) => body.includes('[page 50]')));
    assert.equal(ran.outcome, 'ready');
    assert.deepEqual(ran.summary.aiFailed, { noAnswer: 1 });
    const fields = ran.facts.map((fact) => fact.fieldName);
    // the AI's lines of the pages that answered, and the rules' line of the page that didn't, held
    assert.ok(fields.includes('t1.line_15000_total_income'));
    assert.ok(fields.includes('t1.line_26000_taxable_income'));
    const middle = ran.facts.filter((fact) => fact.fieldName.startsWith('t1.line_23600'));
    assert.equal(middle.length, 1);
    assert.equal(middle[0].extractedValue, '52700.00');
    assert.ok(isHeld(middle[0]));
  });

  it('rules: asks the AI only for the identification page, however long the return', async () => {
    const ran = await run('rules', reader());
    assert.equal(ran.outcome, 'ready');
    assert.deepEqual(ran.blocks.map(pagesIn), [[1]]);
    assert.deepEqual(notFound(ran.facts), NOT_FOUND_ON_PAGE_1);
    assert.deepEqual(ran.summary.singleFields, {
      't1.tax_year': 'kept',
      't1.first_name': 'held:notFound',
      't1.last_name': 'held:notFound',
      't1.date_of_birth': 'held:notFound',
      't1.email': 'notPrinted',
    });
    assert.deepEqual(values(ran.facts), [
      ['t1.tax_year', '2025', null],
      // #818: the blank name and date of birth, held as not found; the email may be left out
      ...['t1.first_name', 't1.last_name', 't1.date_of_birth'].map((fieldName) => [fieldName, '', NOT_FOUND_HOLD]),
      ['t1.line_15000_total_income', '61240.00', null],
      ['t1.line_23600_net_income', '52700.00', null],
      ['t1.line_26000_taxable_income', '45000.00', null],
    ]);
  });

  it('rules: an AI that never answers costs only the AI’s fields: READY, the rules’ lines kept, the fields held and counted', async () => {
    const ran = await run('rules', reader(() => true));
    assert.equal(ran.outcome, 'ready');
    assert.equal(ran.document.status, 'READY');
    assert.equal(ran.document.failureReason, null);
    assert.deepEqual(ran.summary.aiFailed, { noAnswer: 1 });
    assert.deepEqual(Object.values(ran.summary.singleFields), Array(5).fill('held:aiFailed'));
    const singles = ran.facts.filter((fact) => !fact.fieldName.startsWith('t1.line_'));
    assert.deepEqual(
      singles.map(({ fieldName, extractedValue, holdReason, pageNumber }) => [fieldName, extractedValue, holdReason, pageNumber]),
      ['t1.tax_year', 't1.first_name', 't1.last_name', 't1.date_of_birth', 't1.email'].map((fieldName) => [fieldName, '', AI_MISSING_HOLD, 1]),
    );
    assert.deepEqual(
      ran.facts.filter((fact) => fact.fieldName.startsWith('t1.line_')).map(({ fieldName, extractedValue }) => [fieldName, extractedValue]),
      [
        ['t1.line_15000_total_income', '61240.00'],
        ['t1.line_23600_net_income', '52700.00'],
        ['t1.line_26000_taxable_income', '45000.00'],
      ],
    );
  });

  // #1042: a fake gate refuses only the request holding page 50, as for what that page showed
  it('ai: a send the gate refuses for a page costs only its own pages; every other request’s lines are stored, READY', async () => {
    const ran = harness({ network: reader(), pages: LONG, environment: { ...ENVIRONMENT, [EXTRACT_MAX_INPUT_TOKENS_VARIABLE]: String(CAP), [T1_LINES_VARIABLE]: 'ai' } });
    const send = ran.dependencies.callModel;
    const refused: number[][] = [];
    ran.dependencies.callModel = async (request) => {
      if (!request.documentBlock.includes('[page 50]')) return send(request);
      refused.push(pagesIn(request.documentBlock));
      throw new SinGateRefusedError('a SIN remained');
    };
    const outcome = await extractDocument('document-1', 'extract-runone', ran.dependencies);
    const summary = JSON.parse(ran.lines[ran.lines.length - 1]);
    assert.equal(outcome, 'ready');
    assert.equal(ran.document.status, 'READY');
    assert.equal(refused.length, 1);
    assert.ok(ran.modelCalls.length >= 10, String(ran.modelCalls.length));
    const read = values(ran.facts).filter(([fieldName]) => String(fieldName).startsWith('t1.line_'));
    assert.deepEqual(read, [
      ['t1.line_15000_total_income', '61240.00', null],
      ['t1.line_26000_taxable_income', '45000.00', null],
    ]);
    const notes = ran.facts.filter((fact) => fact.fieldName === `t1.${PAGE_NOT_READ}`);
    assert.deepEqual(notes.map(({ pageNumber, holdReason }) => [pageNumber, holdReason]), [[refused[0][0], sinRefusedHold(refused[0])]]);
    assert.deepEqual(summary.aiFailed, { gateRefused: 1 });
    assert.equal(summary.gateRule, 'unmasked_sin');
    assert.equal(summary.gateRefusedSends, 1);
    assert.doesNotMatch(JSON.stringify(ran.facts.map(({ fieldName, fieldLabel, extractedValue, holdReason }) => [fieldName, fieldLabel, extractedValue, holdReason])), /\d{9}/);
  });

  it('rules: a SIN stop still ends the run, whatever the AI', async () => {
    const ran = await run('rules', async () => {
      throw new SinGateRefusedError('synthetic');
    });
    assert.equal(ran.outcome, 'failed');
    assert.equal(ran.facts.length, 0);
  });
});

describe('page groups', () => {
  const page = (pageNumber: number, size: number): PageWords => ({ pageNumber, words: Array.from({ length: size }, () => ({ text: 'x', line: 'l', boxX: 0, boxY: 0, boxWidth: 0, boxHeight: 0, confidence: null })) });
  const fitsUnder = (cap: number) => (group: readonly PageWords[]) => group.reduce((sum, one) => sum + one.words.length, 0) <= cap;
  it('keeps page order, fills each group as far as it fits, and gives a page too large alone its own group', () => {
    const groups = pageGroups([page(1, 3), page(2, 3), page(3, 8), page(4, 2), page(5, 2), page(6, 2)], fitsUnder(6));
    assert.deepEqual(groups.map((group) => group.map((one) => one.pageNumber)), [[1, 2], [3], [4, 5, 6]]);
  });
  it('one group when everything fits, none for no pages', () => {
    assert.deepEqual(pageGroups([page(1, 1), page(2, 1)], fitsUnder(6)).length, 1);
    assert.deepEqual(pageGroups([], fitsUnder(6)), []);
  });
  it('identification pages: those printing the word, two at most, else the first page', () => {
    const named = (pageNumber: number, text: string) => placedPage(pageNumber, [text]);
    assert.deepEqual(identificationPages([named(1, 'Cover'), named(2, 'Step 1 – Identification'), named(3, 'Total')]).map((one) => one.pageNumber), [2]);
    assert.deepEqual(identificationPages([named(1, 'Étape 1 – Identification et autres renseignements'), named(2, 'Identification'), named(3, 'IDENTIFICATION.')]).map((one) => one.pageNumber), [1, 2]);
    assert.deepEqual(identificationPages([named(4, 'Cover'), named(5, 'Total')]).map((one) => one.pageNumber), [4]);
    assert.deepEqual(identificationPages([named(1, 'Identification-number 12')]).map((one) => one.pageNumber), [1]);
  });
  // #840: a long return prints "Identification" on summary pages too, before the form's own page
  it('identification pages: one printing "Date of birth" and then its eight digit boxes comes first', () => {
    const pages = (...texts: string[][]) => texts.map((lines, index) => placedPage(index + 1, lines));
    const sent = (...texts: string[][]) => identificationPages(pages(...texts)).map((one) => one.pageNumber);
    const cover = ['Cover'];
    const summary = ['Identification', 'Name Testcase'];
    const legend = 'Date of birth (Year Month Day) Language of correspondence';
    // the form's page, with the legend between the label and the boxes, a box bar glued in, the boxes on the next line, or in French
    assert.deepEqual(sent(cover, summary, summary, ['Identification', legend, '1 9 8 0 0 5 1 7']), [2, 4]);
    assert.deepEqual(sent(summary, summary, ['Identification', legend, '1 98 0|0 51 7']), [1, 3]);
    assert.deepEqual(sent(summary, summary, ['Date of birth', '1 9 8 0 0 5 1 7']), [1, 3]);
    assert.deepEqual(sent(summary, summary, ['Date de naissance (Année Mois Jour) 1 9 8 0 0 5 1 7']), [1, 3]);
    // another number before the boxes is passed over
    assert.deepEqual(sent(summary, summary, ['Date of birth 12 1 9 8 0 0 5 1 7']), [1, 3]);
    // the real re-read of #850 (shapes only): a numbered choice printed after the boxes on their line
    assert.deepEqual(sent(summary, summary, ['Date of birth 1 98 0|0 51 7 1 Married']), [1, 3]);
    // but one more digit before the choice, or two digits, is one more box
    for (const page of [['Date of birth 1 9 8 0 0 5 1 7 2 1 Married'], ['Date of birth 1 9 8 0 0 5 1 7 12 Married']]) {
      assert.deepEqual(sent(summary, summary, page), [1, 2], page[0]);
    }
    // two pages print it: both are sent, and a summary page is not
    assert.deepEqual(sent(cover, summary, ['Date of birth 1 9 8 0 0 5 1 7'], summary, ['Date of birth 1 9 8 0 0 5 1 7']), [3, 5]);
    // not a date: four digits, nine digits, no real day, the label in a sentence, boxes too far after the label, or before it
    const notADate = [
      ['Date of birth 1 9 8 0'],
      ['Date of birth 1 9 8 0 0 5 1 7 2'],
      ['Date of birth 1 9 8 0 1 3 1 7'],
      ['Enter your spouse’s date of birth on the next page'],
      [`Date of birth ${Array.from({ length: 40 }, () => 'word').join(' ')} 1 9 8 0 0 5 1 7`],
      ['1 9 8 0 0 5 1 7 Date of birth'],
    ];
    for (const page of notADate) assert.deepEqual(sent(summary, summary, page), [1, 2], page[0].slice(0, 30));
    // no "Identification" anywhere: the boxes' page, else the first page, as before
    assert.deepEqual(sent(cover, ['Date of birth 1 9 8 0 0 5 1 7']), [2]);
    assert.deepEqual(sent(cover, ['Total']), [1]);
  });
});

describe('merged form inventory and T1 safeguards', () => {
  const inventory = (facts: import('../check-facts.ts').CheckedFact[]): import('../all-form-fields.ts').FieldInventory => ({
    facts, pages: 1, nativeFields: 0, rejected: 0, sends: 0, inputTokens: 0, outputTokens: 0, durationMs: 0,
  });
  const noAnswer = async (): Promise<import('../call-model.ts').ModelAnswer> => ({
    answer: {}, sends: 1, estimatedInputTokens: 0, estimateUsd: 0, usage: null,
  });

  it('keeps sum checks active when the inventory also stores blank lines', async () => {
    const pages = [placedPage(1, [
      '2025 Income Tax and Benefit Return',
      'Workers benefits 14400 1,200.00',
      'Social assistance 14500',
      'Federal supplements 14600',
      'Benefits subtotal 14700 1,200.01',
      '5010-R E (25) Page 1 of 8',
    ])];
    const ran = harness({ pages, environment: { ...ENVIRONMENT, [T1_LINES_VARIABLE]: 'rules' } });
    ran.dependencies.callModel = noAnswer;
    ran.dependencies.extractAllFields = async () => inventory([]);
    assert.equal(await extractDocument('document-merge', 'extract-merge', ran.dependencies), 'ready');
    const summary = JSON.parse(ran.lines[ran.lines.length - 1]);
    assert.equal(summary.sums.failed, 1);
    assert.ok(ran.facts.find(fact => fact.fieldName.startsWith('t1.line_14700'))?.holdReason?.includes('doesn’t add up'));
    assert.ok(ran.facts.some(fact => fact.fieldName.startsWith('t1.line_14500') && fact.extractionState === 'blank'));
  });

  // #1001: a made-up line number off the list, printed with nothing beside it, is stored as a
  // blank; owner, 12-06: with the plain blank reason, as a listed one, so it is no line to check
  it('stores an off-list line printed empty as a plain blank', async () => {
    const pages = [placedPage(1, ['2025 Income Tax and Benefit Return', 'Employment income 10100 1,200.00', 'Social assistance 14500', 'Other credits 99999', '5010-R E (25) Page 1 of 8'])];
    const ran = harness({ pages, environment: { ...ENVIRONMENT, [T1_LINES_VARIABLE]: 'rules' } });
    ran.dependencies.callModel = noAnswer;
    ran.dependencies.extractAllFields = async () => skippedFieldInventory();
    assert.equal(await extractDocument('document-off-list', 'extract-off-list', ran.dependencies), 'ready');
    const blank = ran.facts.filter((fact) => fact.extractionState === 'blank');
    assert.deepEqual(blank.map((fact) => [fact.fieldName.slice(0, 't1.line_00000'.length), fact.extractedValue, fact.holdReason]), [
      ['t1.line_14500', '', 'This tax line is blank on the uploaded form.'],
      ['t1.line_99999', '', 'This tax line is blank on the uploaded form.'],
    ]);
    assert.equal(JSON.parse(ran.lines[ran.lines.length - 1]).blankLines, 2);
  });

  // #926: made-up returns. The tax year is filed on a fact only once the return's tax year is
  // approved, so a new fact stores no year; what it stores is that it follows the return's year.
  it('every fact of a T1, blank lines too, follows the return’s tax year, whatever the year and however many lines are blank', async () => {
    const BLANK_LINES = ['Social assistance 14500', 'Federal supplements 14600', 'Other income 13000', 'Taxable capital gains 12700'];
    for (const [year, blankLines] of [[2025, 1], [2025, 4], [2019, 2], [2023, 0]] as const) {
      const pages = [placedPage(1, [
        `${year} Income Tax and Benefit Return`,
        'Employment income 10100 1,200.00',
        ...BLANK_LINES.slice(0, blankLines),
        `5010-R E (${String(year).slice(2)}) Page 1 of 8`,
      ])];
      const ran = harness({ pages, environment: { ...ENVIRONMENT, [T1_LINES_VARIABLE]: 'rules' } });
      ran.dependencies.callModel = noAnswer;
      ran.dependencies.extractAllFields = async () => skippedFieldInventory();
      assert.equal(await extractDocument('document-year', 'extract-year', ran.dependencies), 'ready');
      const blank = ran.facts.filter((fact) => fact.extractionState === 'blank');
      assert.equal(blank.length, blankLines, `${year}`);
      assert.ok(blank.every((fact) => fact.extractedValue === '' && fact.status === 'PENDING' && fact.fieldName.startsWith('t1.line_')));
      // #930: the hold stays on a stored blank, so code that doesn't know the state never approves it
      assert.deepEqual([...new Set(blank.map((fact) => fact.holdReason))], blankLines === 0 ? [] : ['This tax line is blank on the uploaded form.']);
      assert.ok(ran.facts.length > blank.length);
      for (const fact of ran.facts) {
        assert.equal(fact.valueYearBasis, 'DOCUMENT', fact.fieldName);
        assert.equal(fact.valueYear, null, fact.fieldName);
        // once the tax year is approved, the move step files each fact under it
        assert.equal(movedValueYear(fact.valueYearBasis, year), year, fact.fieldName);
      }
    }
  });

  // #937: made-up returns. A blank line is stored whether or not the file has the return's own
  // footers and whether or not the all-fields step exists; a number no rule read is a held row.
  it('stores every blank line and one held row for an unread number, with CRA footers or none, with the all-fields step or without', async () => {
    for (const footed of [true, false]) {
      for (const allFields of [true, false]) {
        const pages = [placedPage(1, [
          '2025 Income Tax and Benefit Return',
          'Employment income 10100 1,200.00',
          'Social assistance 14500',
          'Other income 13000 31258+',
          'Taxable capital gains 12700',
          ...(footed ? ['5010-R E (25) Page 1 of 8'] : ['Client copy']),
        ])];
        const ran = harness({ pages, environment: { ...ENVIRONMENT, [T1_LINES_VARIABLE]: 'rules' } });
        ran.dependencies.callModel = noAnswer;
        if (allFields) ran.dependencies.extractAllFields = async () => skippedFieldInventory();
        const where = `${footed} ${allFields}`;
        assert.equal(await extractDocument('document-lines', 'extract-lines', ran.dependencies), 'ready', where);
        const lines = ran.facts.filter((fact) => fact.fieldName.startsWith('t1.line_'));
        assert.deepEqual(
          lines.map((fact) => [fact.fieldName.slice(0, 13), fact.extractedValue, fact.extractionState ?? null, fact.holdReason]).sort(),
          [
            ['t1.line_10100', '1200.00', null, null],
            ['t1.line_12700', '', 'blank', 'This tax line is blank on the uploaded form.'],
            ['t1.line_13000', '', null, LINE_NOT_READ_HOLD],
            ['t1.line_14500', '', 'blank', 'This tax line is blank on the uploaded form.'],
          ],
          where,
        );
        const summary = JSON.parse(ran.lines[ran.lines.length - 1]);
        assert.equal(summary.blankLines, 2, where);
        assert.equal(summary.linesHeldEmpty, 1, where);
        // #929's rule: the blanks are no rows in Review, the held line is one
        const rows = paneRows(lines.map((fact, index) => ({ id: `fact-${index}`, status: fact.status, fieldName: fact.fieldName, extractedValue: fact.extractedValue, editedValue: null, holdReason: fact.holdReason, extractionState: fact.extractionState ?? null, pageNumber: fact.pageNumber, valueYear: fact.valueYear, valueYearBasis: fact.valueYearBasis }) as never)).listed;
        assert.equal(rows.length, 2, where);
      }
    }
  });

  // PM on #942: a blank line is no value read. A return where nothing was read fails with the
  // "no values" sentence, with CRA footers or none; one held row is enough to keep it for a person
  it('never calls a return ready on blank lines alone, with CRA footers or none, with the all-fields step or without', async () => {
    for (const footed of [true, false]) {
      for (const allFields of [true, false]) {
        const run = async (extra: string[]) => {
          const pages = [placedPage(1, [
            '2025 Income Tax and Benefit Return',
            'Employment income 10100',
            'Social assistance 14500',
            ...extra,
            ...(footed ? ['5010-R E (25) Page 1 of 8'] : ['Client copy']),
          ])];
          const ran = harness({ pages, environment: { ...ENVIRONMENT, [T1_LINES_VARIABLE]: 'rules' } });
          ran.dependencies.callModel = noAnswer;
          if (allFields) ran.dependencies.extractAllFields = async () => skippedFieldInventory();
          const outcome = await extractDocument('document-lines', 'extract-lines', ran.dependencies).catch((error: unknown) => (error instanceof Error ? error.constructor.name : 'thrown'));
          return { outcome, ran };
        };
        const where = `${footed} ${allFields}`;
        const empty = await run([]);
        assert.equal(empty.outcome, 'failed', where);
        assert.equal(empty.ran.document.failureReason, EXTRACT_SENTENCES.noValues, where);
        assert.deepEqual(empty.ran.facts, [], where);
        const held = await run(['Other income 13000 31258+']);
        assert.equal(held.outcome, 'ready', where);
        assert.deepEqual(held.ran.facts.filter((fact) => fact.holdReason === LINE_NOT_READ_HOLD).length, 1, where);
      }
    }
  });

  it('keeps the birth date hold when a local reader replaces the single field', async () => {
    const pages = [placedPage(1, [
      '2025 Income Tax and Benefit Return',
      'Date of birth 1 9 8 0 0 5 1 7 Language',
      'Employment income 10100 1,200.00',
      '5010-R E (25) Page 1 of 8',
    ])];
    const ran = harness({ pages, environment: { ...ENVIRONMENT, [T1_LINES_VARIABLE]: 'rules' } });
    ran.dependencies.callModel = noAnswer;
    ran.dependencies.extractAllFields = async () => inventory([{
      fieldName: 't1.date_of_birth', extractedValue: '1980-05-17', pageNumber: 1,
      boxX: .2, boxY: .2, boxWidth: .3, boxHeight: .03, confidence: null,
      sourceMethod: 't1-comb-dual-ocr', extractionState: 'present', holdReason: null,
    }]);
    assert.equal(await extractDocument('document-merge', 'extract-merge', ran.dependencies), 'ready');
    const dates = ran.facts.filter(fact => fact.fieldName === 't1.date_of_birth');
    assert.equal(dates.length, 1);
    assert.equal(dates[0].sourceMethod, 't1-comb-dual-ocr');
    assert.ok(dates[0].holdReason?.includes('birth date runs into the next word'));
  });
});

// #924: the step Twenty is given, with its family switch, on a stand-in client.
describe('the all-fields step is off for a T1', () => {
  const stepFor = (documentFamily: string) => {
    const queries: unknown[] = [];
    const client = {
      query: async (request: never) => {
        queries.push(request);
        return { extractedDocuments: { edges: [{ node: { documentFamily, attachment: [], pageImages: [] } }] } };
      },
      mutation: async () => {
        throw new Error('the all-fields step writes nothing');
      },
    };
    const { extractAllFields } = createTwentyExtractDependencies(Date.now(), client as never);
    assert.ok(extractAllFields);
    return { queries, extractAllFields };
  };
  const pages = [placedPage(1, [
    '2025 Income Tax and Benefit Return',
    'Workers benefits 14400 1,200.00',
    'Social assistance 14500',
    'Federal supplements 14600',
    'Benefits subtotal 14700 1,200.00',
    '5010-R E (25) Page 1 of 8',
  ])];

  it('lists TAX_FORM and not T1', () => {
    assert.deepEqual(ALL_FIELDS_STEP_FAMILIES, ['TAX_FORM']);
  });

  it('a T1 is read with the single-fields send only, and its blank lines are still stored', async () => {
    const ran = harness({ pages, environment: { ...ENVIRONMENT, [T1_LINES_VARIABLE]: 'rules' } });
    let sends = 0;
    ran.dependencies.callModel = async () => {
      sends += 1;
      return { answer: {}, sends: 1, estimatedInputTokens: 0, estimateUsd: 0, usage: null };
    };
    const step = stepFor('T1');
    ran.dependencies.extractAllFields = step.extractAllFields;
    assert.equal(await extractDocument('document-step-off', 'extract-stepoff', ran.dependencies), 'ready');
    assert.equal(sends, 1);
    // the family is read, and nothing after it: no file, no page picture
    assert.equal(step.queries.length, 1);
    const blank = ran.facts.filter((fact) => fact.fieldName.startsWith('t1.line_14500'));
    assert.equal(blank.length, 1);
    assert.equal(blank[0].extractionState, 'blank');
    assert.equal(blank[0].extractedValue, '');
    assert.ok(ran.facts.some((fact) => fact.fieldName.startsWith('t1.line_14400') && fact.extractedValue === '1200.00'));
    const summary = JSON.parse(ran.lines[ran.lines.length - 1]);
    assert.equal(summary.allFieldsStep, 'off');
    assert.equal('formInventory' in summary, false);
  });

  it('a T1 gets an inventory that holds nothing and says it was skipped', async () => {
    const step = stepFor('T1');
    const inventory = await step.extractAllFields('document-step-off', pages, 'model-name', 'extract-stepoff');
    assert.deepEqual(inventory, skippedFieldInventory());
    assert.equal(inventory.skipped, true);
    assert.deepEqual(inventory.facts, []);
    assert.equal(inventory.sends, 0);
  });

  it('a tax form still goes into the step', async () => {
    const step = stepFor('TAX_FORM');
    // no page, so the step sends nothing; what comes back is its own count, not the skipped one
    const inventory = await step.extractAllFields('document-step-on', [], 'model-name', 'extract-stepon');
    assert.equal('skipped' in inventory, false);
    assert.equal(inventory.pages, 0);
    assert.equal(inventory.doclingPages, 0);
  });
});

// #1085: every T1 line is stored with the name its page prints, whichever step read it. Made-up return.
describe('T1 line names are the page’s own words (#1085)', () => {
  const pages = [
    placedPage(1, [
      '2025 Income Tax and Benefit Return',
      'Total income 15000 53,380.00',
      // the book calls 41700 "Minimum tax"; this page prints other words
      'Adjusted federal tax 41700 1,234.00',
      // printed with no amount: a blank line
      'Income after deductions 26000',
    ]),
  ];
  const all = documentWords(pages);
  const id = (text: string): string => {
    const word = all?.words.find((candidate) => candidate.text === text);
    assert.ok(word !== undefined, text);
    return word.id;
  };
  const blank = { raw_text: '', word_ids: [] as string[], confidence: 0 };
  const line = (code: string, amount: string) => ({ line_code: code, code_word_ids: [id(code)], amount_raw_text: amount, amount_word_ids: [id(amount)], confidence: 0.9 });
  const network: Network = async () => ({
    status: 200,
    text: async () =>
      JSON.stringify({
        choices: [
          {
            message: { content: JSON.stringify({ tax_year: { raw_text: '2025', word_ids: [id('2025')], confidence: 0.95 }, first_name: blank, last_name: blank, date_of_birth: blank, email: blank, lines: [line('15000', '53,380.00'), line('41700', '1,234.00')] }) },
            finish_reason: 'stop',
          },
        ],
      }),
  });
  const names = async (mode: string | undefined) => {
    const ran = harness({ network, pages, environment: { ...ENVIRONMENT, ...(mode === undefined ? {} : { [T1_LINES_VARIABLE]: mode }) } });
    assert.equal(await extractDocument('document-1', 'extract-runone', ran.dependencies), 'ready', mode);
    return ran.facts.filter((fact) => fact.fieldName.startsWith('t1.line_')).map(({ fieldName, fieldLabel }) => [fieldName.slice(8, 13), fieldLabel]);
  };

  it('the AI’s lines, the rules’ lines and a blank line are each named by the words beside their number', async () => {
    const expected = [
      ['15000', 'Total income'],
      ['41700', 'Adjusted federal tax'],
      ['26000', 'Income after deductions'],
    ];
    for (const mode of [undefined, 'rules']) assert.deepEqual(await names(mode), expected, mode);
  });

  it('control: the stored names don’t change, and no name is a stored name', async () => {
    const ran = harness({ network, pages, environment: { ...ENVIRONMENT, [T1_LINES_VARIABLE]: 'rules' } });
    assert.equal(await extractDocument('document-1', 'extract-runone', ran.dependencies), 'ready');
    const lines = ran.facts.filter((fact) => fact.fieldName.startsWith('t1.line_'));
    assert.deepEqual(lines.map((fact) => fact.fieldName), ['t1.line_15000_total_income', 't1.line_41700', 't1.line_26000_taxable_income']);
    for (const fact of lines) assert.doesNotMatch(fact.fieldLabel ?? '', /_|^Line \d/, fact.fieldName);
  });
});

// #1202: a made-up return page in #1158's row shape, its line 31260 printed with a form's name before
// its code, leaders, and its row number on both readings, inside a table block of the words file
describe('a proven blank is stored with its proof, in rules and AI modes (#1202)', () => {
  const TARGET = '31260';
  const ROWS = [['31200', '118'], ['31217', '119'], [TARGET, '120'], ['31900', '121'], ['32300', '122']] as const;
  const TABLE = { kind: 'table', text: '', box: { boxX: 0.03, boxY: 0.01, boxWidth: 0.9, boxHeight: 0.2 } };
  const place = (text: string, x: number, at: number) => ({ text, line: `p1-l${at}`, boxX: x, boxY: 0.02 * (at + 1), boxWidth: 0.007 * [...text].length, boxHeight: 0.012, confidence: null });
  const leftOf = (code: string) => (code === TARGET ? ['5000-D1'] : []);
  const FOOTER = '5000-R E (24) Page 4 of 8';
  const pageOf = (blocks = [TABLE]): PageWordsFile => ({
    pageNumber: 1,
    words: [
      ...'2024 Federal tax credits'.split(' ').map((text, k) => place(text, 0.05 + 0.07 * k, 0)),
      ...ROWS.flatMap(([code, row], k) => [
        ...['Amount', 'for', 'something', ...leftOf(code)].map((text, j) => place(text, j === 3 ? 0.4 : 0.05 + 0.07 * j, k + 1)),
        place(code, 0.6, k + 1),
        place('..........', 0.66, k + 1),
        place(row, 0.78, k + 1),
      ]),
      // the main return's footer: since #1212 a tax year read off any other page is held
      ...FOOTER.split(' ').map((text, k) => place(text, 0.05 + 0.07 * k, 40)),
    ],
    // text: ['2024 Federal tax credits', ...ROWS.map(([code, row]) => ['Amount for something', ...leftOf(code), code, '..........', row].join(' '))].join('\n'),
    text: ['2024 Federal tax credits', ...ROWS.map(([code, row]) => ['Amount for something', ...leftOf(code), code, '..........', row].join(' ')), FOOTER].join('\n'),
    blocks,
    flags: [],
  });
  const answer = (pages: readonly PageWordsFile[], year: boolean): Network => {
    const all = documentWords(pages);
    const blank = { raw_text: '', word_ids: [] as string[], confidence: 0 };
    const yearWord = all?.words.find((word) => word.text === '2024')?.id ?? '';
    const taxYear = year ? { raw_text: '2024', word_ids: [yearWord], confidence: 0.95 } : blank;
    return async () => ({
      status: 200,
      text: async () =>
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ tax_year: taxYear, first_name: blank, last_name: blank, date_of_birth: blank, email: blank, lines: [] }) }, finish_reason: 'stop' }],
        }),
    });
  };
  const inventoryOf = (facts: import('../check-facts.ts').CheckedFact[]): import('../all-form-fields.ts').FieldInventory => ({
    facts, pages: 1, nativeFields: 0, rejected: 0, sends: 0, inputTokens: 0, outputTokens: 0, durationMs: 0,
  });
  const run = async (mode: string, { year = true, blocks = [TABLE], inventory = [] as import('../check-facts.ts').CheckedFact[] } = {}) => {
    const pages = [pageOf(blocks)];
    const ran = harness({ network: answer(pages, year), pages, environment: { ...ENVIRONMENT, [T1_LINES_VARIABLE]: mode } });
    ran.dependencies.extractAllFields = async () => (inventory.length === 0 ? skippedFieldInventory() : inventoryOf(inventory));
    const outcome = await extractDocument('document-proof', 'extract-proof', ran.dependencies);
    const summary = JSON.parse(ran.lines[ran.lines.length - 1]);
    return { outcome, summary, target: ran.facts.filter((fact) => fact.fieldName.startsWith(`t1.line_${TARGET}`)) };
  };
  const valueFact = (fieldName: string): import('../check-facts.ts').CheckedFact => ({
    fieldName, extractedValue: '45.00', pageNumber: 1, boxX: 0.05, boxY: 0.3, boxWidth: 0.04, boxHeight: 0.012, confidence: null, holdReason: null,
  });

  for (const mode of ['rules', 'ai']) {
    it(`stores the line blank with its answer box, method and year in ${mode} mode`, async () => {
      const { outcome, summary, target } = await run(mode);
      assert.equal(outcome, 'ready', mode);
      assert.equal(target.length, 1, mode);
      const [fact] = target;
      assert.deepEqual([fact.extractedValue, fact.extractionState, fact.sourceMethod, fact.holdReason, fact.pageNumber], ['', 'blank', T1_BLANK_PROOF, BLANK_LINE_SENTENCE, 1], mode);
      // the answer box, from the code's right edge to the row number's left edge; its year follows the return's
      assert.equal(Math.round((fact.boxX ?? 0) * 1000), 635, mode);
      assert.equal(fact.valueYearBasis, 'DOCUMENT', mode);
      assert.equal(summary.blankProof.proven, 1, mode);
      assert.deepEqual(summary.blankProof.blanks.map((one: { code: string; year: number; page: number }) => [one.code, one.year, one.page]), [[TARGET, 2024, 1]], mode);
      assert.deepEqual(summary.blankProof.blanks[0].checks, { flanked: true, block: true, noHidden: true, textWitness: true, leadersOrColumn: true, taxYear: true, noValueSameYear: true }, mode);
      assert.match(summary.blankProof.limit, /both OCR readings/);
      assert.doesNotMatch(JSON.stringify(summary.blankProof), /visually verified/i);
    });

    it(`keeps the line held with no tax year read in ${mode} mode`, async () => {
      const { summary, target } = await run(mode, { year: false });
      assert.ok(target.every((fact) => fact.sourceMethod !== T1_BLANK_PROOF && fact.extractionState !== 'blank'), mode);
      assert.equal(summary.blankProof, undefined, mode);
    });

    it(`keeps the line held without a layout block in ${mode} mode (control)`, async () => {
      const { target } = await run(mode, { blocks: [] });
      assert.ok(target.every((fact) => fact.sourceMethod !== T1_BLANK_PROOF && fact.extractionState !== 'blank'), mode);
    });

    it(`never stores a blank beside a value for the line in the same year in ${mode} mode`, async () => {
      const { summary, target } = await run(mode, { inventory: [valueFact(`t1.line_${TARGET}`)] });
      assert.deepEqual(target.map((fact) => fact.extractedValue), ['45.00'], mode);
      assert.equal(summary.blankProof.refusedSameYear, 1, mode);
      assert.equal(summary.blankProof.proven, 0, mode);
    });

    it(`keeps the blank beside a value for the line in the prior year's column in ${mode} mode`, async () => {
      const { summary, target } = await run(mode, { inventory: [{ ...valueFact(`t1.line_${TARGET}`), column: { kind: 'prior' } }] });
      assert.equal(summary.blankProof.proven, 1, mode);
      assert.equal(summary.blankProof.refusedSameYear, 0, mode);
      assert.ok(target.some((fact) => fact.sourceMethod === T1_BLANK_PROOF && fact.extractionState === 'blank'), mode);
    });

    // review of #1242: the stored facts carry two document years, so the return's own year is unknown
    it(`holds the line again when the stored facts carry two tax years in ${mode} mode`, async () => {
      const { summary, target } = await run(mode, { inventory: [{ ...valueFact('t1.tax_year'), extractedValue: '2023' }] });
      assert.equal(summary.blankProof.refusedNoYear, 1, mode);
      assert.equal(summary.blankProof.proven, 0, mode);
      assert.ok(target.every((fact) => fact.sourceMethod !== T1_BLANK_PROOF && fact.extractionState !== 'blank'), mode);
    });

    // #1230 settles a blank by its state alone, so the proof's blank leaves Review as main's blanks do
    it(`stores a proof blank that Review settles, with main's blank sentence, in ${mode} mode`, async () => {
      const { target } = await run(mode);
      const [fact] = target;
      assert.equal(fact.holdReason, BLANK_LINE_SENTENCE, mode);
      const pending = { ...fact, id: 'fact-1', status: 'PENDING', editedValue: null, extractionState: fact.extractionState ?? null };
      assert.equal(isSettledBlank(pending), true, mode);
    });

    it(`holds the line again when only a copy of it has a value in ${mode} mode`, async () => {
      const { target } = await run(mode, { inventory: [valueFact(`t1.line_${TARGET}.on_schedule`)] });
      const own = target.filter((fact) => !fact.fieldName.includes('.on_'));
      assert.deepEqual(own.map((fact) => [fact.extractedValue, fact.holdReason, fact.extractionState ?? null, fact.sourceMethod ?? null]), [['', LINE_NOT_READ_HOLD, null, null]], mode);
    });
  }
});

// review of #1242: a proven blank whose object was copied before the same-year check still ends
// unproven, never stored as a proven blank while the summary counts it refused
describe('a copied proof blank fails closed (#1202)', () => {
  const box = { boxX: 0.635, boxY: 0.08, boxWidth: 0.145, boxHeight: 0.012 };
  const proof = { region: box, line: { ...box, boxX: 0.6, boxWidth: 0.18 }, checks: { flanked: true, block: true, noHidden: true, textWitness: true, leadersOrColumn: true, besideRowNumber: false } };
  const fact = (fieldName: string, extractedValue: string, more: Partial<import('../check-facts.ts').CheckedFact> = {}): import('../check-facts.ts').CheckedFact => ({
    fieldName, extractedValue, pageNumber: 1, ...box, confidence: null, holdReason: null, ...more,
  });
  const blank = fact('t1.line_31260_blank', '', { extractionState: 'blank', sourceMethod: T1_BLANK_PROOF, holdReason: BLANK_LINE_SENTENCE });

  // the line's own value drops the blank; a value on a copy of the line only holds it again
  for (const [why, fieldName, kept] of [['beside the line’s own value', 't1.line_31260', 2], ['beside a copy of the line with a value', 't1.line_31260.on_schedule', 3]] as const) {
    it(`leaves no proof blank ${why}`, () => {
      const facts = [fact('t1.tax_year', '2024'), { ...blank }, fact(fieldName, '45.00')];
      const summary = checkedBlankProofs(facts, new Map([[blank, { code: '31260', proof }]]), undefined, {});
      assert.equal(summary.refusedSameYear, 1);
      assert.deepEqual(facts.filter((one) => one.sourceMethod === T1_BLANK_PROOF || one.extractionState === 'blank'), []);
      assert.equal(facts.length, kept);
      if (kept === 3) assert.equal(facts.find((one) => one.fieldName === blank.fieldName)?.holdReason, LINE_NOT_READ_HOLD);
    });
  }
});

// #1212 review P1-1 (advisor, 11-23): a Summary's copy of a line, through the whole run, in both ways
// of reading the lines. The made-up model reads every "code amount" pair each request shows it.
describe('a line a T1 Summary repeats, read in ai and in rules (#1212)', () => {
  const blank = { raw_text: '', word_ids: [] as string[], confidence: 0 };
  const reading = (body: string) => {
    const block = (JSON.parse(body) as { messages: { content: string }[] }).messages[1].content;
    const rows = block.split('\n').map((row) => row.split(' ').filter((part) => /^w\d+:/.test(part)));
    const year = rows.find((row) => row.some((part) => part.endsWith(':Return')))?.find((part) => part.endsWith(':2024'));
    const lines = rows.flatMap((row) =>
      row.flatMap((part, index) => {
        const [codeId, code] = part.split(':');
        const next = row[index + 1];
        if (!/^\d{5}$/.test(code) || next === undefined) return [];
        const [amountId, amount] = next.split(':');
        // a request showing the Summary is less sure of its lines: one print read twice keeps the lower
        return [{ line_code: code, code_word_ids: [codeId], amount_raw_text: amount, amount_word_ids: [amountId], confidence: block.includes(':Summary') ? 0.6 : 0.9 }];
      }),
    );
    return {
      tax_year: year === undefined ? blank : { raw_text: '2024', word_ids: [year.split(':')[0]], confidence: 0.95 },
      first_name: blank,
      last_name: blank,
      date_of_birth: blank,
      email: blank,
      lines,
    };
  };
  const network: Network = async (_url, init) => ({
    status: 200,
    text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify(reading(String(init?.body))) }, finish_reason: 'stop' }] }),
  });
  const pagesWith = (summaryTotal: string) => [
    placedPage(1, ['2024 Income Tax and Benefit Return', 'Step 1 Identification and other information', 'Total income 15000 63,234.56', '5000-R E (24) Page 1 of 8']),
    placedPage(2, ['T1 Summary 2024', `Total income 15000 ${summaryTotal}`]),
  ];
  // a cap each page fits alone and the two never fit together: one request per page
  const capFor = (pages: PageWordsFile[]) =>
    String(
      Math.max(
        ...pages.map((page) => {
          const one = documentWords([page]);
          assert.ok(one !== undefined);
          return estimateTokens(JSON.stringify(modelBody({ model: 'mistral-small-latest', family: SCHEMA_PACK.T1, documentBlock: documentBlock(one, 'qwertyasdfgh') })));
        }),
      ),
    );
  const run = async (mode: string, pages: PageWordsFile[], apart = false) => {
    const environment = { ...ENVIRONMENT, [T1_LINES_VARIABLE]: mode, ...(apart ? { [EXTRACT_MAX_INPUT_TOKENS_VARIABLE]: capFor(pages) } : {}) };
    const ran = harness({ network, pages, environment });
    const outcome = await extractDocument('document-1', 'extract-runone', ran.dependencies);
    return { ...ran, outcome, summary: JSON.parse(ran.lines[ran.lines.length - 1]) };
  };
  const LINE = 't1.line_15000_total_income';
  const onLine = (facts: FactRow[]) => facts.filter((fact) => fact.fieldName === LINE).map((fact) => fact.extractedValue);
  const copies = (facts: FactRow[]) =>
    facts.filter((fact) => fact.fieldName.startsWith(`${LINE}.on_`)).map((fact) => [fact.fieldName, fact.extractedValue, fact.holdReason !== null]);

  for (const mode of ['ai', 'rules']) {
    it(`${mode}: two amounts: the line is the main return’s alone; the Summary’s is never stored as the line`, async () => {
      const ran = await run(mode, pagesWith('64,234.56'));
      assert.equal(ran.outcome, 'ready');
      assert.deepEqual(onLine(ran.facts), ['63234.56']);
      assert.ok(copies(ran.facts).every(([, value]) => value === '64234.56'), mode);
      if (mode === 'ai') {
        assert.deepEqual(copies(ran.facts), [[`${LINE}.on_summary`, '64234.56', true]]);
        assert.ok(ran.facts.filter((fact) => fact.fieldName === LINE).every((fact) => fact.holdReason !== null));
      }
    });

    it(`${mode}: the same amount, the two pages in one request or two: one value for the line`, async () => {
      for (const apart of [false, true]) {
        const ran = await run(mode, pagesWith('63,234.56'), apart);
        assert.equal(ran.outcome, 'ready', String(apart));
        if (mode === 'ai') assert.equal(ran.summary.groups, apart ? 2 : 1);
        assert.deepEqual(onLine(ran.facts), ['63234.56'], `${mode} apart=${apart}`);
        if (mode === 'ai') assert.deepEqual(copies(ran.facts), [[`${LINE}.on_summary`, '63234.56', false]], `apart=${apart}`);
        // read in two requests, the one stored value is never surer than the less sure reading
        if (mode === 'ai') assert.deepEqual(ran.facts.filter((fact) => fact.fieldName === LINE).map((fact) => fact.confidence), [0.6], `apart=${apart}`);
      }
    });
  }
});

// #1212 review r3 P1-1: a two-year comparison page's last-year column, read by a model that takes a
// row's last amount, in ai and in rules: the line is this year's main return print alone
describe('last year’s column on a two-year page, read in ai and in rules (#1212)', () => {
  const blank = { raw_text: '', word_ids: [] as string[], confidence: 0 };
  const COLUMNS = [0.62, 0.8];
  const reading = (body: string, twoYearRowsOnly: boolean) => {
    const block = (JSON.parse(body) as { messages: { content: string }[] }).messages[1].content;
    const rows = block.split('\n').map((row) => row.split(' ').filter((part) => /^w\d+:/.test(part)));
    const year = rows.find((row) => row.some((part) => part.endsWith(':Return')))?.find((part) => part.endsWith(':2024'));
    const lines = rows.flatMap((row) => {
      const at = row.findIndex((part) => /^\d{5}$/.test(part.split(':')[1]));
      const amounts = at === -1 ? [] : row.slice(at + 1).filter((part) => /^[\d,]+\.\d{2}$/.test(part.split(':')[1]));
      if (amounts.length === 0 || (twoYearRowsOnly && amounts.length < 2)) return [];
      const [codeId, code] = row[at].split(':');
      const [amountId, amount] = amounts[amounts.length - 1].split(':');
      return [{ line_code: code, code_word_ids: [codeId], amount_raw_text: amount, amount_word_ids: [amountId], confidence: 0.9 }];
    });
    return {
      tax_year: year === undefined ? blank : { raw_text: '2024', word_ids: [year.split(':')[0]], confidence: 0.95 },
      first_name: blank,
      last_name: blank,
      date_of_birth: blank,
      email: blank,
      lines,
    };
  };
  const pages = [
    placedPage(1, ['2024 Income Tax and Benefit Return', 'Step 1 Identification and other information', 'Total income 15000 63,234.56', '5000-R E (24) Page 1 of 8']),
    placedPage(2, [
      'Two-year comparison',
      [...flowLine('Item and code'), [COLUMNS[0], '2024'], [COLUMNS[1], '2023']],
      [...flowLine('Total income'), [0.4, '15000'], [COLUMNS[0], '63,234.56'], [COLUMNS[1], '58,000.00']],
    ]),
  ];
  const run = async (mode: string, twoYearRowsOnly: boolean) => {
    const network: Network = async (_url, init) => ({
      status: 200,
      text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify(reading(String(init?.body), twoYearRowsOnly)) }, finish_reason: 'stop' }] }),
    });
    const ran = harness({ network, pages, environment: { ...ENVIRONMENT, [T1_LINES_VARIABLE]: mode } });
    const outcome = await extractDocument('document-1', 'extract-runone', ran.dependencies);
    return { ...ran, outcome };
  };
  const LINE = 't1.line_15000_total_income';

  for (const mode of ['ai', 'rules']) {
    for (const twoYearRowsOnly of [false, true]) {
      it(`${mode}: last year’s 58,000.00 is filed under 2023, never as this year’s line${twoYearRowsOnly ? ' (cited alone)' : ''}`, async () => {
        const ran = await run(mode, twoYearRowsOnly);
        assert.equal(ran.outcome, 'ready');
        const ofLine = ran.facts.filter((fact) => fact.fieldName.startsWith(LINE));
        // this year's line: the main return's print alone, never last year's amount
        const thisYear = ofLine.filter((fact) => fact.fieldName === LINE && fact.valueYear === null);
        assert.ok(thisYear.every((fact) => fact.extractedValue === '63234.56'), mode);
        const prior = ofLine.filter((fact) => fact.extractedValue === '58000.00');
        assert.equal(prior.length, 1, mode);
        assert.deepEqual([prior[0].valueYear, prior[0].valueYearBasis], [2023, 'OWN'], mode);
        if (mode === 'ai') {
          assert.equal(prior[0].fieldName, `${LINE}.on_other_page`);
          assert.equal(prior[0].holdReason, otherYearHold('other', 2023));
          assert.deepEqual(thisYear.map((fact) => fact.extractedValue), twoYearRowsOnly ? [] : ['63234.56']);
        }
      });
    }
  }
});

// #1212 review r4 P1-1: the CRA's page 2 repeats the first step's heading "(continued)"; it is still one return
describe('one return whose page 2 carries its first step on, read in ai and in rules (#1212, review r4 P1-1)', () => {
  const blank = { raw_text: '', word_ids: [] as string[], confidence: 0 };
  const reading = (body: string) => {
    const tokens = (JSON.parse(body) as { messages: { content: string }[] }).messages[1].content.split(/\s+/).filter((part) => /^w\d+:/.test(part));
    const cite = (text: string) => {
      const token = tokens.find((part) => part.slice(part.indexOf(':') + 1) === text);
      return token === undefined ? blank : { raw_text: text, word_ids: [token.split(':')[0]], confidence: 0.95 };
    };
    const [code, amount] = [cite('15000'), cite('63,234.56')];
    return {
      tax_year: cite('2024'),
      first_name: cite('Avery'),
      last_name: cite('Testcase'),
      date_of_birth: blank,
      email: cite('a.b@example.com'),
      lines: [{ line_code: '15000', code_word_ids: code.word_ids, amount_raw_text: '63,234.56', amount_word_ids: amount.word_ids, confidence: 0.9 }],
    };
  };
  const pages = [
    placedPage(1, [
      '2024 Income Tax and Benefit Return',
      'Step 1 – Identification and other information',
      'First name Avery',
      'Last name Testcase',
      'Email address a.b@example.com',
      'Total income 15000 63,234.56',
      '5000-R E (24) Page 1 of 8',
    ]),
    placedPage(2, ['Protected B when completed', 'Step 1 – Identification and other information (continued)', 'Elections Canada', 'Foreign property', '5000-R E (24) Page 2 of 8']),
  ];

  for (const mode of ['ai', 'rules']) {
    it(`${mode}: the name and email the main return prints are kept, never held as two returns`, async () => {
      const network: Network = async (_url, init) => ({
        status: 200,
        text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify(reading(String(init?.body))) }, finish_reason: 'stop' }] }),
      });
      const ran = harness({ network, pages, environment: { ...ENVIRONMENT, [T1_LINES_VARIABLE]: mode } });
      assert.equal(await extractDocument('document-1', 'extract-runone', ran.dependencies), 'ready');
      assert.deepEqual(
        ['t1.first_name', 't1.last_name', 't1.email'].map((fieldName) => ran.facts.filter((fact) => fact.fieldName === fieldName).map((fact) => [fact.extractedValue, fact.pageNumber, fact.holdReason])),
        [[['Avery', 1, null]], [['Testcase', 1, null]], [['a.b@example.com', 1, null]]],
      );
      assert.ok(ran.facts.every((fact) => fact.holdReason !== TWO_RETURNS_HOLD), mode);
    });
  }
});

// #1203 (scope addition): five outcomes of a line stay apart in what is stored: a printed No, a
// printed zero, a blank, an unreadable answer and a page never read. A made-up summary page, read
// by the rules; page 2's OCR failed, so it has no words and is not processed.
describe('a printed No, a zero, a blank, an unreadable answer and a page not read are stored apart (#1203)', () => {
  const cell = (code: string, answer: string, words: string): PlacedLine => [[0.05, code], ...(answer === '' ? [] : [[0.15, answer] as const]), ...flowLine(words, 0.25)];
  const pages = [
    placedPage(1, ['Condensed summary 2025', cell('26600', 'No', 'Foreign property'), cell('10100', '0.00', 'Employment income'), cell('17700', '', 'Deemed resident'), cell('26000', 'N0', 'Taxable income')]),
  ];
  const year = documentWords([pages[0]])?.words.find((word) => word.text === '2025')?.id ?? '';
  const blank = { raw_text: '', word_ids: [] as string[], confidence: 0 };
  const answer = { tax_year: { raw_text: '2025', word_ids: [year], confidence: 0.95 }, first_name: blank, last_name: blank, date_of_birth: blank, email: blank, lines: [] };
  const network: Network = async () => ({
    status: 200,
    text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) }, finish_reason: 'stop' }] }),
  });

  it('each is stored with its own state and value', async () => {
    const ran = harness({ network, pages, ocrFailedPages: ['2'], environment: { ...ENVIRONMENT, [T1_LINES_VARIABLE]: 'rules' } });
    assert.equal(await extractDocument('document-1', 'extract-runone', ran.dependencies), 'ready');
    const stored = (pattern: RegExp) => ran.facts.filter((fact) => pattern.test(fact.fieldName)).map(({ extractionState, extractedValue }) => [extractionState ?? null, extractedValue]);
    const outcomes = {
      no: stored(/^t1\.line_26600/),
      zero: stored(/^t1\.line_10100/),
      blank: stored(/^t1\.line_17700/),
      unreadable: stored(/^t1\.line_26000/),
      notProcessed: stored(new RegExp(`^t1\\.${PAGE_NOT_READ}$`)),
    };
    assert.deepEqual(outcomes, {
      no: [['unchecked', 'No']],
      zero: [[null, '0.00']],
      blank: [['blank', '']],
      unreadable: [['unreadable', '']],
      notProcessed: [[null, '']],
    });
    // the zero and the page note share a state, never a place: a page note is no line
    const signatures = Object.values(outcomes).map((rows) => JSON.stringify(rows));
    assert.equal(new Set(signatures).size, 5);
    const no = ran.facts.find((fact) => fact.fieldName.startsWith('t1.line_26600'));
    assert.equal(no?.holdReason, null);
    assert.equal(no?.sourceMethod, T1_PRINTED_CHOICE);
  });
});

// #1250 review P2-c: the AI reads the T1's lines by default. A line the AI also read keeps both rows,
// and the rules' answer is held, so "Approve all" never approves two rows that may disagree.
describe('a printed answer beside the AI’s own reading of the line is held (#1250)', () => {
  const cell = (code: string, answer: string, words: string): PlacedLine => [[0.05, code], [0.15, answer], ...flowLine(words, 0.25)];
  // page 2 prints the No line again with an amount, which the AI reads as the line's
  const pages = [
    placedPage(1, ['Condensed summary 2025', cell('26600', 'No', 'Foreign property'), cell('17700', 'No', 'Deemed resident')]),
    placedPage(2, ['Condensed summary', [[0.05, '26600'], ...flowLine('Foreign property', 0.25), [0.7, '1.00']]]),
  ];
  const all = documentWords(pages);
  const id = (text: string, at = 0): string => all?.words.filter((word) => word.text === text)[at]?.id ?? '';
  const blank = { raw_text: '', word_ids: [] as string[], confidence: 0 };
  const answer = {
    tax_year: { raw_text: '2025', word_ids: [id('2025')], confidence: 0.95 },
    first_name: blank,
    last_name: blank,
    date_of_birth: blank,
    email: blank,
    lines: [{ line_code: '26600', code_word_ids: [id('26600', 1)], amount_raw_text: '1.00', amount_word_ids: [id('1.00')], confidence: 0.9 }],
  };
  const network: Network = async () => ({
    status: 200,
    text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) }, finish_reason: 'stop' }] }),
  });

  it('holds the rules’ answer for a line the AI read, and keeps one the AI left alone', async () => {
    const ran = harness({ network, pages, environment: { ...ENVIRONMENT, [T1_LINES_VARIABLE]: 'ai' } });
    assert.equal(await extractDocument('document-1', 'extract-runone', ran.dependencies), 'ready');
    const choice = (code: string) => ran.facts.find((fact) => fact.fieldName.startsWith(`t1.line_${code}`) && fact.sourceMethod === T1_PRINTED_CHOICE);
    assert.match(choice('26600')?.holdReason ?? '', new RegExp(`${AI_READ_TOO_HOLD}$`));
    assert.equal(choice('17700')?.holdReason, null);
  });
});
