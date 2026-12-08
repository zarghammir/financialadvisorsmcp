// #845: one document read again by a tree's own extractDocument, with a stub in place of the model.
// The AI's answer isn't stored, so the stub rebuilds it from the stored facts: each fact with a value
// answers with the words in its stored box (L2's replay on #844, faithful at its base).
import { slug } from '../extract/check-facts.ts';
import type { DocumentWord, DocumentWords, PageWords } from '../extract/document-words.ts';
import type { ExtractDocumentDependencies, ExtractOutcome, FactRow } from '../extract/extract-document.ts';
import type { FamilySchema } from '../extract/schema-pack.ts';
import type { StoredFact } from './answer-key.ts';

export type ReplayFact = StoredFact & {
  pageNumber: number | null;
  boxX: number | null;
  boxY: number | null;
  boxWidth: number | null;
  boxHeight: number | null;
  confidence: number | null;
  holdReason?: string | null;
};

// the code that reads, taken from the tree being scored (its base or its head), never this file's own
export type TreeReader = {
  extractDocument: (documentId: string, runId: string, dependencies: ExtractDocumentDependencies) => Promise<ExtractOutcome>;
  documentWords: (files: readonly PageWords[]) => DocumentWords | undefined;
  parsePageWordsFile: (bytes: Uint8Array) => PageWords | undefined;
  withoutHidden: (pages: readonly PageWords[]) => PageWords[];
  familySchema: (family: unknown) => FamilySchema | undefined;
};

export type ReplayInput = {
  documentFamily: string;
  files: readonly { label: string; bytes: Uint8Array }[];
  stored: readonly ReplayFact[];
  environment?: Record<string, string | undefined>;
};

export type Replay = { outcome: ExtractOutcome | 'thrown'; facts: FactRow[]; notRebuilt: number };

// any model the gate allows: nothing is sent, the stub answers
const REPLAY_ENVIRONMENT = {
  WEALFLOW_EXTRACT_MODEL: 'mistral-small-latest',
  MISTRAL_EXTRACT_USD_PER_MTOK_IN: '1',
  MISTRAL_EXTRACT_USD_PER_MTOK_OUT: '1',
};
const SIDE_WORD = /^(?:cr|dr)$/i;
const blank = { raw_text: '', word_ids: [] as string[] };
const cell = (words: readonly DocumentWord[]) => ({ raw_text: words.map((word) => word.text).join(' '), word_ids: words.map((word) => word.id) });
const hasValue = (fact: ReplayFact) => (fact.extractedValue ?? '').trim() !== '';

// a word belongs to a box when its middle is inside it, with 2% of the box's size to spare
export const wordsInBox = (fact: ReplayFact, words: readonly DocumentWord[]): DocumentWord[] => {
  const { pageNumber, boxX, boxY, boxWidth, boxHeight } = fact;
  if (pageNumber === null || boxX === null || boxY === null || boxWidth === null || boxHeight === null) return [];
  const spare = Math.max(boxWidth, boxHeight) * 0.02;
  return words.filter((word) => {
    const [middleX, middleY] = [word.boxX + word.boxWidth / 2, word.boxY + word.boxHeight / 2];
    return word.pageNumber === pageNumber && middleX >= boxX - spare && middleX <= boxX + boxWidth + spare && middleY >= boxY - spare && middleY <= boxY + boxHeight + spare;
  });
};

const lineOf = (words: readonly DocumentWord[], word: DocumentWord) =>
  words.filter((one) => one.pageNumber === word.pageNumber && one.line === word.line).sort((left, right) => left.boxX - right.boxX);

// a row's amount, its code word and what follows: a box drawn from the code on holds the code too
const rowParts = (fact: ReplayFact, words: readonly DocumentWord[]) => {
  const inBox = wordsInBox(fact, words);
  if (inBox.length === 0) return undefined;
  const line = lineOf(words, inBox[0]);
  const code = /\.line_([0-9]{3,5})/.exec(fact.fieldName)?.[1];
  const codeWord = code === undefined ? undefined : line.find((word) => word.text === code);
  if (code !== undefined && codeWord === undefined) return undefined;
  const afterCode = codeWord === undefined ? inBox : inBox.filter((word) => word.boxX > codeWord.boxX);
  const first = afterCode.findIndex((word) => /[0-9]/.test(word.text));
  if (first === -1) return undefined;
  const amount = afterCode.slice(first);
  const next = line.find((word) => word.boxX > amount[amount.length - 1].boxX);
  const label = line.filter((word) => word.boxX < amount[0].boxX && (codeWord === undefined || word.boxX > codeWord.boxX) && /\p{L}/u.test(word.text));
  return { codeWord, amount, label, side: next !== undefined && SIDE_WORD.test(next.text.trim()) ? next : undefined };
};

// a row with no code is named by its label, so the label is the words that give its stored name back;
// a single letter left before them is the row's item (the RRSP statement's A, B, C)
const labelFor = (name: string, label: readonly DocumentWord[]): { item: DocumentWord[]; description: readonly DocumentWord[] } => {
  for (let start = 0; start < label.length; start += 1) {
    if (`row_${slug(label.slice(start))}` !== name) continue;
    const letter = start > 0 && /^\p{L}$/u.test(label[start - 1].text) ? [label[start - 1]] : [];
    return { item: letter, description: label.slice(start) };
  }
  return { item: [], description: label };
};

// the answer the stored facts stand for, on one request's words. Counts each fact it couldn't rebuild.
export const rebuildAnswer = (family: FamilySchema, stored: readonly ReplayFact[], words: DocumentWords): { answer: Record<string, unknown>; notRebuilt: number } => {
  let notRebuilt = 0;
  const answer: Record<string, unknown> = {};
  for (const field of family.singleFields) {
    const fact = stored.find((one) => one.fieldName === field.fieldName && (one.partyIndex ?? null) === null && hasValue(one));
    const cited = fact === undefined ? [] : wordsInBox(fact, words.words);
    if (fact !== undefined && cited.length === 0) notRebuilt += 1;
    answer[field.key] = cited.length === 0 ? { ...blank, confidence: 0 } : { ...cell(cited), confidence: fact?.confidence ?? 0.9 };
  }
  const prefix = `${family.fieldPrefix}.`;
  const rows = stored.filter((fact) => hasValue(fact) && fact.fieldName.startsWith(prefix) && /^(line_|row_)/.test(fact.fieldName.slice(prefix.length)) && !fact.fieldName.includes('.on_'));
  const onThese = rows.filter((fact) => words.words.some((word) => word.pageNumber === fact.pageNumber));
  const lines: unknown[] = [];
  for (const fact of family.lines === 'noticeRows' || family.lines === 'lineCodes' ? onThese : []) {
    const parts = rowParts(fact, words.words);
    if (parts === undefined) {
      notRebuilt += 1;
      continue;
    }
    const confidence = fact.confidence ?? 0.9;
    if (family.lines === 'lineCodes') {
      if (parts.codeWord === undefined) {
        notRebuilt += 1;
        continue;
      }
      const amount = cell(parts.amount);
      lines.push({ line_code: parts.codeWord.text, code_word_ids: [parts.codeWord.id], amount_raw_text: amount.raw_text, amount_word_ids: amount.word_ids, confidence });
    } else {
      const named = parts.codeWord === undefined ? labelFor(fact.fieldName.slice(prefix.length), parts.label) : { item: [], description: parts.label };
      lines.push({
        section: blank,
        line_code: parts.codeWord === undefined ? blank : cell([parts.codeWord]),
        item: named.item.length === 0 ? blank : cell(named.item),
        description: cell(named.description),
        amount: cell(parts.amount),
        cr_dr: parts.side === undefined ? blank : cell([parts.side]),
        confidence,
      });
    }
  }
  // a T2's parties aren't rebuilt: its Schedule 50 rows are the rules' own (rowsAlone)
  if (family.lines === 'parties') answer.parties = [];
  else if (family.lines !== 'none') answer.lines = lines;
  return { answer, notRebuilt };
};

const pagesOfBlock = (block: string): number[] => [...block.matchAll(/^\[page (\d+)\]$/gm)].map((match) => Number(match[1]));

type AnswerFor = (family: FamilySchema, words: DocumentWords) => { answer: unknown; notRebuilt: number };

// a document read through the tree's extractDocument, the stub answering each request with answerFor
export const readWithAnswer = async (reader: TreeReader, input: ReplayInput, answerFor: AnswerFor): Promise<Replay> => {
  const facts: FactRow[] = [];
  let notRebuilt = 0;
  const family = reader.familySchema(input.documentFamily);
  const files = input.files.map((file, index) => ({ label: file.label, url: `replay:${index}`, bytes: file.bytes }));
  const pages = reader.withoutHidden(files.flatMap((file) => reader.parsePageWordsFile(file.bytes) ?? []));
  const quiet = () => undefined;
  const dependencies: ExtractDocumentDependencies = {
    claimDocument: async () => true,
    readClaimedDocument: async () => ({
      documentFamily: input.documentFamily,
      personId: 'replay-person',
      companyId: 'replay-company',
      pageWords: files.map(({ label, url }) => ({ label, url })),
    }),
    releaseClaim: async () => undefined,
    readWordsFile: async (file) => files.find((one) => one.url === file.url)?.bytes ?? new Uint8Array(),
    countFacts: async () => 0,
    createFacts: async (rows) => {
      facts.push(...rows);
    },
    finishDocument: async () => true,
    callModel: async (request) => {
      const onBlock = pagesOfBlock(request.documentBlock);
      const words = reader.documentWords(pages.filter((page) => onBlock.includes(page.pageNumber)));
      if (family === undefined || words === undefined) throw new Error('the replay has no words for this request');
      const rebuilt = answerFor(family, words);
      notRebuilt += rebuilt.notRebuilt;
      return { answer: rebuilt.answer, sends: 0, estimatedInputTokens: 0, estimateUsd: 0, usage: null };
    },
    environment: { ...REPLAY_ENVIRONMENT, ...input.environment },
    logger: { info: quiet },
    newTag: () => 'replay',
  };
  try {
    return { outcome: await reader.extractDocument('replay-document', 'replay-run', dependencies), facts, notRebuilt };
  } catch {
    // a tree that throws reads nothing: every key value it held is lost, never hidden
    return { outcome: 'thrown', facts: [], notRebuilt };
  }
};

export const replayDocument = (reader: TreeReader, input: ReplayInput): Promise<Replay> =>
  readWithAnswer(reader, input, (family, words) => rebuildAnswer(family, input.stored, words));
