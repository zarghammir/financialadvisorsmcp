import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { countPdfPages } from '../count-pdf-pages.ts';
import { INTAKE_LIMIT_DEFAULTS } from '../intake-limits.ts';
import {
  mayProcess,
  type CreationFacts,
  type CreatorFields,
  type DocumentForIntake,
  type MayProcessDependencies,
} from '../may-process.ts';
import { type VirusScanResult } from '../virus-scan.ts';
import { makeLockedPdf, makePdf, makePng, makeWindowsExecutable } from './fixtures.ts';

type FakeStore = {
  document: DocumentForIntake & { status?: string };
  contentByUrl: Record<string, Uint8Array>;
  scanResult: VirusScanResult;
  scannedFileIds: string[];
  corrections: CreatorFields[];
};

const makeStore = (): FakeStore => ({
  document: {
    id: 'document-1',
    name: 'scan.png',
    createdAt: '2026-11-09T12:00:00.000Z',
    creatorMemberId: 'member-1',
    files: [{ fileId: 'file-a', url: 'https://files.test/a' }],
  },
  contentByUrl: {
    'https://files.test/a': makePng(800, 600),
    'https://files.test/b': makeWindowsExecutable(),
  },
  scanResult: 'not_scanned',
  scannedFileIds: [],
  corrections: [],
});

const dependenciesFor = (store: FakeStore): MayProcessDependencies => ({
  limits: { ...INTAKE_LIMIT_DEFAULTS },
  loadDocument: async (documentId) =>
    documentId === store.document.id ? structuredClone(store.document) : undefined,
  listUploaderDocuments: async () => [store.document],
  readFileHead: async (url, maxBytes) => {
    const content = store.contentByUrl[url];
    if (content === undefined) {
      throw new Error('not found');
    }
    return { head: content.subarray(0, maxBytes), sizeInBytes: content.length };
  },
  countPdfPages,
  scanFile: async ({ fileId }) => {
    store.scannedFileIds.push(fileId);
    return store.scanResult;
  },
  correctCreation: async (_documentId, corrected) => {
    store.corrections.push(corrected);
    Object.assign(store.document, corrected);
  },
});

const reasonOf = async (store: FakeStore): Promise<string> => {
  const verdict = await mayProcess('document-1', dependenciesFor(store));
  return verdict.accepted ? `accepted:${verdict.kind}` : verdict.reason;
};

describe('mayProcess', () => {
  it('accepts a good file and runs the scan last', async () => {
    const store = makeStore();
    assert.equal(await reasonOf(store), 'accepted:png');
    assert.deepEqual(store.scannedFileIds, ['file-a']);
  });

  it('ignores a status the client forged, because it never reads status', async () => {
    const store = makeStore();
    store.document.files = [{ fileId: 'file-b', url: 'https://files.test/b' }];
    store.document.status = 'READY';
    assert.equal(await reasonOf(store), 'unsupported_type');
  });

  it('checks the file stored now, so swapping it after an accept is caught', async () => {
    const store = makeStore();
    assert.equal(await reasonOf(store), 'accepted:png');
    store.document.files = [{ fileId: 'file-b', url: 'https://files.test/b' }];
    assert.equal(await reasonOf(store), 'unsupported_type');
  });

  it('does not scan a file that a cheaper check already rejected', async () => {
    const store = makeStore();
    store.document.files = [{ fileId: 'file-b', url: 'https://files.test/b' }];
    await reasonOf(store);
    assert.deepEqual(store.scannedFileIds, []);
  });

  it('rejects a file the scanner flags', async () => {
    const store = makeStore();
    store.scanResult = 'infected';
    assert.equal(await reasonOf(store), 'scanner_rejected');
  });

  it('refuses a document with no file, two files, or a file it cannot read', async () => {
    const store = makeStore();
    store.document.files = [];
    assert.equal(await reasonOf(store), 'no_file');
    store.document.files = [
      { fileId: 'file-a', url: 'https://files.test/a' },
      { fileId: 'file-c', url: 'https://files.test/a' },
    ];
    assert.equal(await reasonOf(store), 'no_file');
    store.document.files = [{ fileId: 'file-x', url: 'https://files.test/missing' }];
    assert.equal(await reasonOf(store), 'file_unreadable');
  });

  it('refuses an unknown document', async () => {
    const verdict = await mayProcess('document-unknown', dependenciesFor(makeStore()));
    assert.equal(verdict.accepted ? undefined : verdict.reason, 'no_file');
  });

  it('counts PDF pages with pdf.js: 300 pass, 301 are rejected before the scan', async () => {
    const store = makeStore();
    store.document.name = 't1.pdf';
    store.contentByUrl['https://files.test/a'] = makePdf(300);
    assert.equal(await reasonOf(store), 'accepted:pdf');
    store.contentByUrl['https://files.test/a'] = makePdf(301);
    const verdict = await mayProcess('document-1', dependenciesFor(store));
    assert.deepEqual(verdict, {
      accepted: false,
      reason: 'too_many_pages',
      message: 'This PDF has 301 pages. The limit is 300.',
    });
    assert.deepEqual(store.scannedFileIds, ['file-a']);
  });

  it('reads the whole PDF when the head is shorter, and refuses a file that changed between reads', async () => {
    const store = makeStore();
    store.document.name = 'long.pdf';
    const longPdf = makePdf(301);
    store.contentByUrl['https://files.test/a'] = longPdf;
    const readLengths: number[] = [];
    const dependencies = dependenciesFor(store);
    const withShortHead = (wholeFileBytes: number): MayProcessDependencies => ({
      ...dependencies,
      readFileHead: async (url, maxBytes) => {
        readLengths.push(maxBytes);
        const read = await dependencies.readFileHead(url, maxBytes);
        const headBytes = maxBytes === longPdf.length ? wholeFileBytes : 1024;
        return { ...read, head: read.head.subarray(0, headBytes) };
      },
    });
    const verdict = await mayProcess('document-1', withShortHead(longPdf.length));
    assert.equal(verdict.accepted ? undefined : verdict.reason, 'too_many_pages');
    assert.equal(readLengths[readLengths.length - 1], longPdf.length);
    const changed = await mayProcess('document-1', withShortHead(longPdf.length - 1));
    assert.equal(changed.accepted ? undefined : changed.reason, 'file_unreadable');
  });

  it('rejects a PDF pdf.js cannot open, without scanning it', async () => {
    const store = makeStore();
    store.document.name = 'broken.pdf';
    store.contentByUrl['https://files.test/a'] = new TextEncoder().encode('%PDF-1.7\nnot a pdf\n');
    assert.equal(await reasonOf(store), 'pdf_unreadable');
    assert.deepEqual(store.scannedFileIds, []);
  });

  it('refuses a PDF that needs a password with its own reason, without scanning it (#515)', async () => {
    const store = makeStore();
    store.document.name = 'locked.pdf';
    store.contentByUrl['https://files.test/a'] = makeLockedPdf();
    const verdict = await mayProcess('document-1', dependenciesFor(store));
    assert.equal(verdict.accepted ? undefined : verdict.reason, 'pdf_needs_password');
    assert.match(verdict.accepted ? '' : verdict.message, /password/i);
    assert.deepEqual(store.scannedFileIds, []);
  });

  it('refuses a PDF whose page count is zero or not a number', async () => {
    for (const pageCount of [0, Number.NaN]) {
      const store = makeStore();
      store.document.name = 'scan.pdf';
      store.contentByUrl['https://files.test/a'] = makePdf(1);
      const verdict = await mayProcess('document-1', {
        ...dependenciesFor(store),
        countPdfPages: async () => pageCount,
      });
      assert.equal(verdict.accepted ? undefined : verdict.reason, 'pdf_unreadable', `${pageCount} pages`);
      assert.deepEqual(store.scannedFileIds, []);
    }
  });

  it('counts the uploader’s own recent documents from the server: the 11th in the window is refused', async () => {
    const store = makeStore();
    const earlier = Array.from({ length: 10 }, (_, index) => ({
      id: `document-0${index}`,
      createdAt: new Date(Date.parse(store.document.createdAt) - (index + 1) * 1000).toISOString(),
    }));
    const listedFor: string[][] = [];
    const verdict = await mayProcess('document-1', {
      ...dependenciesFor(store),
      listUploaderDocuments: async (creatorMemberId, sinceIso, untilIso) => {
        listedFor.push([creatorMemberId ?? 'none', sinceIso, untilIso]);
        return [...earlier, store.document];
      },
    });
    assert.equal(verdict.accepted ? undefined : verdict.reason, 'too_many_at_once');
    // The window ends at the document's own creation, so later uploads can't crowd it out.
    assert.deepEqual(listedFor, [['member-1', '2026-11-09T11:59:00.000Z', store.document.createdAt]]);
  });

  describe('on create, a record that doesn’t match the create event is made true, then judged (CR-1 B1)', () => {
    const honest: CreationFacts = { senderMemberId: 'member-1', checkedAt: '2026-11-09T12:00:01.000Z' };

    // Only the real sender's bucket is full, so the 11th is refused only if it counts against them.
    const createCheck = async (change: Partial<DocumentForIntake>, creation = honest, store = makeStore()) => {
      Object.assign(store.document, change);
      const secondsBefore = (seconds: number) => new Date(Date.parse(honest.checkedAt) - seconds * 1000).toISOString();
      const tenEarlier = Array.from({ length: 10 }, (_, index) => ({ id: `earlier-${index}`, createdAt: secondsBefore(index + 2) }));
      const listUploaderDocuments = async (creatorMemberId: string | null) =>
        creatorMemberId === creation.senderMemberId ? [...tenEarlier, store.document] : [store.document];
      const verdict = await mayProcess('document-1', { ...dependenciesFor(store), listUploaderDocuments }, creation);
      return { store, reason: verdict.accepted ? `accepted:${verdict.kind}` : verdict.reason };
    };
    const correctedTo = (senderMemberId: string | null) => [{ creatorMemberId: senderMemberId, createdAt: honest.checkedAt }];

    it('leaves an honest record alone', async () => {
      const { store, reason } = await createCheck({});
      assert.equal(reason, 'too_many_at_once');
      assert.deepEqual(store.corrections, []);
    });

    it('counts a createdBy naming a colleague or a made-up member against the real uploader', async () => {
      for (const forgedMemberId of ['member-2', 'random-1']) {
        const { store, reason } = await createCheck({ creatorMemberId: forgedMemberId });
        assert.equal(reason, 'too_many_at_once', forgedMemberId);
        assert.deepEqual(store.corrections, correctedTo('member-1'));
      }
    });

    it('moves a member forging no member to their own bucket, and an API create forging a member to the shared one', async () => {
      const member = await createCheck({ creatorMemberId: null });
      assert.equal(member.reason, 'too_many_at_once');
      assert.deepEqual(member.store.corrections, correctedTo('member-1'));
      const api = await createCheck({}, { senderMemberId: null, checkedAt: honest.checkedAt });
      assert.equal(api.reason, 'too_many_at_once');
      assert.deepEqual(api.store.corrections, correctedTo(null));
    });

    it('resets a createdAt set back a whole window, or ahead of the server clock, to the server clock', async () => {
      // Set back, its own window would hold none of the ten; reset, it holds all ten.
      assert.equal((await createCheck({ createdAt: '2026-11-09T11:59:01.000Z' })).reason, 'too_many_at_once');
      for (const createdAt of ['2026-11-09T11:59:01.000Z', '2026-11-09T12:00:07.000Z', 'not a date']) {
        assert.deepEqual((await createCheck({ createdAt })).store.corrections, correctedTo('member-1'), createdAt);
      }
      for (const createdAt of ['2026-11-09T11:59:01.001Z', '2026-11-09T12:00:06.000Z']) {
        assert.deepEqual((await createCheck({ createdAt })).store.corrections, [], createdAt);
      }
    });

    it('does not loop: the corrected record passes the next check with no further rewrite', async () => {
      const first = await createCheck({ creatorMemberId: 'member-2' });
      const again = await createCheck({}, honest, first.store);
      assert.equal(again.reason, first.reason);
      assert.deepEqual(first.store.corrections, correctedTo('member-1'));
    });
  });
});
