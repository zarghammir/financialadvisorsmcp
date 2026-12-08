import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { SYNTHETIC_NOA_PAGES } from '../../extract/__tests__/synthetic-noa.ts';
import { pageWordsBytes, SYNTHETIC_T1_PAGES } from '../../extract/__tests__/synthetic-t1.ts';
import { type StoredFile } from '../../extract/extract-document.ts';
import { type PageWordsFile } from '../../pipeline/read-document.ts';
import { type ClassifyDocumentDependencies, classifyDocument, type ClassifyFields } from '../classify-document.ts';
import { CLASSIFIER_VERSION } from '../family.ts';
import { familyNote } from '../family-note.ts';
import { pickFromEvent, recordPersonPick } from '../twenty-person-pick.ts';
import { wordsFileWhole } from '../twenty-classify-document.ts';
import { readyToExtract } from '../../extract/twenty-extract-document.ts';
import { LABEL_IDS } from '../labels.ts';

// The sorting step with fakes for Twenty: made-up words files only, no network, no model.

type Document = { family: string; classifiedAt: string | null; fields: ClassifyFields | undefined };

const fileOf = (page: PageWordsFile): StoredFile => ({
  label: `page-${String(page.pageNumber).padStart(4, '0')}-words.json`,
  url: `/file/words-${page.pageNumber}`,
});

const harness = (pages: PageWordsFile[], family = 'UNKNOWN') => {
  const document: Document = { family, classifiedAt: null, fields: undefined };
  const lines: string[] = [];
  const reads: string[] = [];
  const dependencies: ClassifyDocumentDependencies = {
    claimDocument: async (_documentId, classifiedAt) => {
      if (document.classifiedAt !== null || document.family !== 'UNKNOWN') return false;
      document.classifiedAt = classifiedAt;
      return true;
    },
    readPageWords: async () => pages.map(fileOf),
    readWordsFile: async (file) => {
      reads.push(file.url);
      const page = pages.find((candidate) => fileOf(candidate).url === file.url);
      if (page === undefined) throw new Error('no such file');
      return pageWordsBytes(page);
    },
    writeResult: async (_documentId, fields) => {
      if (document.family !== 'UNKNOWN') return false;
      document.fields = fields;
      if ('documentFamily' in fields) document.family = fields.documentFamily;
      return true;
    },
    now: () => new Date('2026-11-11T00:00:00.000Z'),
    logger: { info: (line) => lines.push(line) },
  };
  return { document, lines, reads, dependencies };
};

const renumbered = (pages: PageWordsFile[], from: number): PageWordsFile[] =>
  pages.map((page, index) => ({ ...page, pageNumber: from + index }));

describe('sorting a document once its pages are read (#521)', () => {
  it('sets a T1’s family from its words, with the rules as its source', async () => {
    const { document, dependencies } = harness(SYNTHETIC_T1_PAGES);
    assert.equal(await classifyDocument('document-1', dependencies), 'classified');
    assert.equal(document.classifiedAt, '2026-11-11T00:00:00.000Z');
    assert.deepEqual(document.fields, {
      documentFamily: 'T1',
      familyConfidence: 1,
      familySource: 'RULES',
      familyReason: null,
      familyMixedFromPage: null,
      familyNote: null,
      classifierLabel: 'personal_tax.t1_return',
      classifierVersion: CLASSIFIER_VERSION,
    });
  });

  it('sets a notice of assessment’s family', async () => {
    const { document, dependencies } = harness(SYNTHETIC_NOA_PAGES);
    assert.equal(await classifyDocument('document-1', dependencies), 'classified');
    assert.equal(document.family, 'NOA');
  });

  it('sorts once: a second delivery of the event reads nothing', async () => {
    const { reads, dependencies } = harness(SYNTHETIC_T1_PAGES);
    await classifyDocument('document-1', dependencies);
    const firstReads = reads.length;
    assert.equal(await classifyDocument('document-1', dependencies), 'not_claimed');
    assert.equal(reads.length, firstReads);
  });

  it('never sorts a document whose family a person already picked', async () => {
    const { document, reads, dependencies } = harness(SYNTHETIC_T1_PAGES, 'NOA');
    assert.equal(await classifyDocument('document-1', dependencies), 'not_claimed');
    assert.deepEqual([document.family, document.fields, reads.length], ['NOA', undefined, 0]);
  });

  // ruling 137: picked at upload, before the pages are read
  for (const family of ['T1', 'NOA', 'T2']) {
    it(`takes a ${family} picked at upload as the person’s, never sorts it, and reads its values`, async () => {
      const uploaded = { id: 'document-1', status: 'UPLOADED', classifiedAt: null, pagesReadAt: null, familySource: null };
      const pick = pickFromEvent({ before: { ...uploaded, documentFamily: 'UNKNOWN' }, after: { ...uploaded, documentFamily: family } });
      assert.deepEqual(pick, { documentId: 'document-1', family });
      const writes: unknown[] = [];
      const client = {
        mutation: async (request: never) => {
          writes.push(request);
          return { updateExtractedDocuments: [{ id: 'document-1' }] };
        },
      };
      assert.equal(await recordPersonPick(client, pick as NonNullable<typeof pick>), true);
      assert.equal((writes[0] as { updateExtractedDocuments: { __args: { data: { familySource: string } } } }).updateExtractedDocuments.__args.data.familySource, 'PERSON');

      const { document, reads, dependencies } = harness(SYNTHETIC_T1_PAGES, family);
      assert.equal(await classifyDocument('document-1', dependencies), 'not_claimed');
      assert.deepEqual([document.family, document.classifiedAt, document.fields, reads.length], [family, null, undefined, 0]);

      const read = { id: 'document-1', status: 'PROCESSING', pagesReadAt: '2026-11-11T00:00:05.000Z', documentFamily: family };
      assert.equal(readyToExtract(read), true);
    });
  }

  it('keeps a family a person picks while it sorts (ruling 74)', async () => {
    const { document, dependencies } = harness(SYNTHETIC_T1_PAGES);
    const read = dependencies.readWordsFile;
    dependencies.readWordsFile = async (file) => {
      document.family = 'NOA';
      return read(file);
    };
    assert.equal(await classifyDocument('document-1', dependencies), 'person_picked');
    assert.deepEqual([document.family, document.fields], ['NOA', undefined]);
  });

  it('holds a T1 with a notice behind it, naming the page the notice starts on', async () => {
    const pages = [...SYNTHETIC_T1_PAGES, ...renumbered(SYNTHETIC_NOA_PAGES, 3)];
    const { document, dependencies } = harness(pages);
    assert.equal(await classifyDocument('document-1', dependencies), 'held');
    assert.equal(document.family, 'UNKNOWN');
    assert.equal(document.fields?.familyReason, 'MIXED');
    assert.equal(document.fields?.familyMixedFromPage, 3);
    assert.equal(
      document.fields?.familyNote,
      'This file may hold two documents. The second starts on page 3. Pick the main one’s document family.',
    );
  });

  it('holds two T1 returns in one file and stores the sentence that asks for one return per file (#933)', async () => {
    const [first, second] = SYNTHETIC_T1_PAGES;
    const heading = ['Identification', 'and', 'other', 'information'].map((text) => ({ ...first.words[0], text, line: 'l9', boxY: 0.6 }));
    const firstPage = { ...first, words: [...first.words, ...heading] };
    const { document, dependencies } = harness([firstPage, second, ...renumbered([firstPage, second], 3)]);
    assert.equal(await classifyDocument('document-1', dependencies), 'held');
    assert.equal(document.family, 'UNKNOWN');
    assert.equal(document.fields?.familyReason, 'MIXED');
    assert.equal(document.fields?.familyMixedFromPage, 3);
    assert.equal(document.fields?.familyNote, 'Second tax return on page 3. Upload one file per person and year, or pick T1 if it’s one return.');
    // one return of the same pages is sorted, not held
    const single = harness([firstPage, second]);
    assert.equal(await classifyDocument('document-1', single.dependencies), 'classified');
  });

  it('holds a sort it is unsure of with a sentence that asks a person to pick', async () => {
    // words no rule scores: main abstains
    const page = SYNTHETIC_T1_PAGES[0];
    const plain = { ...page, words: ['Lunch', 'menu', 'today'].map((text, index) => ({ ...page.words[index], text })) };
    const { document, dependencies } = harness([plain]);
    assert.equal(await classifyDocument('document-1', dependencies), 'held');
    assert.equal(document.family, 'UNKNOWN');
    assert.equal(document.fields?.familyReason, 'UNSURE');
    assert.equal(document.fields?.familyNote, 'We couldn’t tell what kind of document this is. Pick its document family.');
  });

  // #977: the return's first page was refused, so its words file is missing
  it('holds a file whose first page was refused on that page, the sentence and the page stored', async () => {
    // words no rule scores, on page 2
    const page = SYNTHETIC_T1_PAGES[0];
    const plain = { ...page, pageNumber: 2, words: ['Lunch', 'menu', 'today'].map((text, index) => ({ ...page.words[index], text })) };
    const { document, lines, dependencies } = harness([plain]);
    dependencies.readRefusedPages = async () => [1, 2];

    assert.equal(await classifyDocument('document-1', dependencies), 'held');

    assert.equal(document.fields?.familyReason, 'UNSURE');
    assert.equal(document.fields?.familyMixedFromPage, 1);
    assert.equal(document.fields?.familyNote, familyNote('UNSURE', 1));
    // page 2 has words, so only page 1 counts as refused
    assert.equal(JSON.parse(lines[0]).refusedPages, 1);
  });

  it('holds a file the sort is unsure of from its first pages, with the plain sentence when a later page was refused', async () => {
    // three full pages of words no rule scores, then page 12 refused
    const page = SYNTHETIC_T1_PAGES[0];
    const menuWords = Array.from({ length: 120 }, (_, index) => ({ ...page.words[0], id: `menu-${index}`, text: ['Lunch', 'menu', 'today'][index % 3], line: `menu-l${Math.floor(index / 10)}`, boxY: 0.3 }));
    const pages = [1, 2, 3].map((pageNumber) => ({ ...page, pageNumber, words: menuWords }));
    const { document, lines, dependencies } = harness(pages);
    dependencies.readRefusedPages = async () => [12];

    assert.equal(await classifyDocument('document-1', dependencies), 'held');

    assert.equal(document.fields?.familyReason, 'UNSURE');
    assert.equal(document.fields?.familyMixedFromPage, null);
    assert.equal(document.fields?.familyNote, 'We couldn’t tell what kind of document this is. Pick its document family.');
    assert.equal(JSON.parse(lines[0]).refusedPages, 1);
  });

  it('sorts as before when the list of refused pages can’t be read', async () => {
    const { document, dependencies } = harness(SYNTHETIC_T1_PAGES);
    dependencies.readRefusedPages = async () => {
      throw new Error('no answer');
    };

    assert.equal(await classifyDocument('document-1', dependencies), 'classified');
    assert.equal(document.fields?.documentFamily, 'T1');
  });

  it('holds a document whose joined words show a SIN, and sorts nothing', async () => {
    const shown = SYNTHETIC_T1_PAGES[1];
    // a made-up number that passes the SIN check, split over three words as a comb prints it
    const leaky = [SYNTHETIC_T1_PAGES[0], { ...shown, words: [{ ...shown.words[0], text: '046' }, { ...shown.words[1], text: '454' }, { ...shown.words[2], text: '286' }] }];
    const { document, lines, dependencies } = harness(leaky);
    assert.equal(await classifyDocument('document-1', dependencies), 'held');
    assert.deepEqual(document.fields, {
      documentFamily: 'UNKNOWN',
      familyConfidence: null,
      familySource: null,
      familyReason: 'SIN_SHOWN',
      familyMixedFromPage: null,
      familyNote: familyNote('SIN_SHOWN', null),
      classifierLabel: null,
      classifierVersion: CLASSIFIER_VERSION,
    });
    assert.equal(document.family, 'UNKNOWN');
    for (const line of lines) {
      assert.ok(!/046|454|286/.test(line), 'a piece of the number reached a log');
      assert.equal(JSON.parse(line).label, undefined);
    }
  });

  const breakPageTwo = (dependencies: ClassifyDocumentDependencies, read: () => Promise<Uint8Array>) => {
    const readWhole = dependencies.readWordsFile;
    dependencies.readWordsFile = async (file) => (file.url === '/file/words-2' ? read() : readWhole(file));
  };
  const unreadable: Array<[string, (dependencies: ClassifyDocumentDependencies) => void]> = [
    // page 2 alone: page 1 would sort the T1 by itself
    ['a words file that is not one', (dependencies) => breakPageTwo(dependencies, async () => Buffer.from('not json'))],
    ['a words file that cannot be read', (dependencies) => breakPageTwo(dependencies, async () => Promise.reject(new Error('gone')))],
    // M16: what was read parses, but the file is longer; only the read-whole guard holds it
    [
      'a words file not read whole',
      (dependencies) =>
        breakPageTwo(dependencies, async () => {
          const head = pageWordsBytes(SYNTHETIC_T1_PAGES[1]);
          return wordsFileWhole({ sizeInBytes: head.length + 1, head });
        }),
    ],
    ['no words files', (dependencies) => (dependencies.readPageWords = async () => [])],
    ['a document no longer there', (dependencies) => (dependencies.readPageWords = async () => undefined)],
  ];
  for (const [name, breakIt] of unreadable) {
    it(`holds ${name} as unreadable`, async () => {
      const { document, dependencies } = harness(SYNTHETIC_T1_PAGES);
      breakIt(dependencies);
      assert.equal(await classifyDocument('document-1', dependencies), 'held');
      assert.equal(document.fields?.familyReason, 'WORDS_UNREADABLE');
      assert.equal(document.fields?.familyNote, familyNote('WORDS_UNREADABLE', null));
    });
  }

  it('holds two files that claim one page as unreadable', async () => {
    const { document, dependencies } = harness(SYNTHETIC_T1_PAGES);
    dependencies.readPageWords = async () => [fileOf(SYNTHETIC_T1_PAGES[0]), { label: 'page-0002-words.json', url: fileOf(SYNTHETIC_T1_PAGES[0]).url }];
    assert.equal(await classifyDocument('document-1', dependencies), 'held');
    assert.equal(document.fields?.familyReason, 'WORDS_UNREADABLE');
  });

  it('marks a failed sort and throws, the claim kept so it is not sorted twice', async () => {
    const { document, dependencies } = harness(SYNTHETIC_T1_PAGES);
    const write = dependencies.writeResult;
    let calls = 0;
    dependencies.writeResult = async (documentId, fields) => {
      calls += 1;
      if (calls === 1) throw new Error('the write failed');
      return write(documentId, fields);
    };
    await assert.rejects(classifyDocument('document-1', dependencies), /the write failed/);
    assert.equal(document.fields?.familyReason, 'FAILED');
    assert.equal(document.fields?.familyNote, familyNote('FAILED', null));
    assert.notEqual(document.classifiedAt, null);
  });

  // a document made with no family at all (null, not the default) would never be in "Documents to sort"
  it('stores the default family with every hold, so a document made with none is still to sort', async () => {
    const page = SYNTHETIC_T1_PAGES[0];
    const plain = { ...page, words: ['Lunch', 'menu', 'today'].map((text, index) => ({ ...page.words[index], text })) };
    const unsure = harness([plain]);
    await classifyDocument('document-1', unsure.dependencies);
    const unreadable = harness(SYNTHETIC_T1_PAGES);
    unreadable.dependencies.readPageWords = async () => [];
    await classifyDocument('document-1', unreadable.dependencies);
    const failed = harness(SYNTHETIC_T1_PAGES);
    failed.dependencies.readPageWords = async () => Promise.reject(new Error('the read failed'));
    await assert.rejects(classifyDocument('document-1', failed.dependencies), /the read failed/);
    assert.deepEqual(
      [unsure, unreadable, failed].map(({ document }) => [document.fields?.familyReason, document.fields?.documentFamily]),
      [
        ['UNSURE', 'UNKNOWN'],
        ['WORDS_UNREADABLE', 'UNKNOWN'],
        ['FAILED', 'UNKNOWN'],
      ],
    );
  });

  it('logs codes and counts only: no word and no document id', async () => {
    const { lines, dependencies } = harness([...SYNTHETIC_T1_PAGES, ...renumbered(SYNTHETIC_NOA_PAGES, 3)]);
    await classifyDocument('document-1', dependencies);
    assert.ok(lines.length > 0);
    // an allowlist: every key, and every text value one of a known set of codes
    const codes: Record<string, (value: unknown) => boolean> = {
      event: (value) => value === 'classify_document',
      version: (value) => value === CLASSIFIER_VERSION,
      outcome: (value) => ['not_claimed', 'classified', 'held', 'person_picked', 'failed'].includes(value as string),
      reason: (value) => value === null || ['UNSURE', 'MIXED', 'CHECKLIST', 'NOT_SUPPORTED', 'SIN_SHOWN', 'WORDS_UNREADABLE', 'FAILED'].includes(value as string),
      label: (value) => LABEL_IDS.has(value as string),
      certainty: (value) => value === null || ['sure', 'fairly_sure', 'unsure'].includes(value as string),
      pages: (value) => Number.isInteger(value),
      words: (value) => Number.isInteger(value),
    };
    for (const line of lines) {
      assert.ok(!line.includes('document-1'));
      for (const [key, value] of Object.entries(JSON.parse(line) as Record<string, unknown>)) {
        assert.ok(codes[key]?.(value), `${key} is not a code a log may hold`);
      }
    }
  });
});

// main's sorter skips a word its page reader saw no ink for; the SIN checks still read it (#714)
describe('sorting with words the page reader marked hidden', () => {
  const hideAll = (page: PageWordsFile): PageWordsFile => ({ ...page, words: page.words.map((word) => ({ ...word, hidden: true })) });
  const shown = SYNTHETIC_T1_PAGES[1];
  // the made-up comb SIN above, and the same with a word between its first two pieces
  const comb = [{ ...shown.words[0], text: '046' }, { ...shown.words[1], text: '454' }, { ...shown.words[2], text: '286' }];
  const combPages = (words: PageWordsFile['words']): PageWordsFile[] => [SYNTHETIC_T1_PAGES[0], { ...shown, words }];
  const splitSin = (hidden: boolean): PageWordsFile[] => {
    const between = { ...comb[0], text: 'Note', boxX: (comb[0].boxX + comb[1].boxX) / 2, boxWidth: 0.01, hidden };
    return combPages([comb[0], between, comb[1], comb[2]]);
  };

  it('sorts a T1 by its seen words when a notice behind it is hidden', async () => {
    const { document, dependencies } = harness([...SYNTHETIC_T1_PAGES, ...renumbered(SYNTHETIC_NOA_PAGES, 3).map(hideAll)]);
    assert.equal(await classifyDocument('document-1', dependencies), 'classified');
    assert.equal(document.family, 'T1');
  });

  it('holds a SIN in hidden words, and one that leaving a hidden word out joins', async () => {
    for (const pages of [combPages(comb.map((word) => ({ ...word, hidden: true }))), splitSin(true)]) {
      const { document, lines, dependencies } = harness(pages);
      assert.equal(await classifyDocument('document-1', dependencies), 'held');
      assert.equal(document.fields?.familyReason, 'SIN_SHOWN');
      for (const line of lines) assert.ok(!/046|454|286/.test(line), 'a piece of the number reached a log');
    }
    // control: the word between, seen, keeps the pieces apart
    const { document, dependencies } = harness(splitSin(false));
    await classifyDocument('document-1', dependencies);
    assert.notEqual(document.fields?.familyReason, 'SIN_SHOWN');
  });
});
