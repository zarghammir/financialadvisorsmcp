import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { claimForClassifying, classifyUpdatedDocument, readPageWords, wordsFileWhole, writeClassification } from '../twenty-classify-document.ts';

const clientAnswering = (answer: unknown) => {
  const requests: unknown[] = [];
  const respond = async (request: never) => {
    requests.push(request);
    return answer;
  };
  return { requests, client: { mutation: respond, query: respond } };
};

const NOT_PICKED = { or: [{ documentFamily: { in: ['UNKNOWN'] } }, { documentFamily: { is: 'NULL' } }] };

describe('claiming a document for sorting (#521)', () => {
  it('takes only a PROCESSING document with its pages read, never sorted, and no family picked', async () => {
    const { requests, client } = clientAnswering({ updateExtractedDocuments: [{ id: 'document-1' }] });
    assert.equal(await claimForClassifying(client, 'document-1', '2026-11-11T00:00:00.000Z'), true);
    assert.deepEqual(requests, [
      {
        updateExtractedDocuments: {
          __args: {
            filter: {
              and: [
                { id: { eq: 'document-1' } },
                { status: { eq: 'PROCESSING' } },
                { pagesReadAt: { is: 'NOT_NULL' } },
                { classifiedAt: { is: 'NULL' } },
                NOT_PICKED,
              ],
            },
            data: { classifiedAt: '2026-11-11T00:00:00.000Z' },
          },
          id: true,
        },
      },
    ]);
  });

  for (const [name, answer] of [
    ['no row: another delivery took it', { updateExtractedDocuments: [] }],
    ['two rows', { updateExtractedDocuments: [{ id: 'document-1' }, { id: 'document-2' }] }],
    ['an answer that is not a list', { updateExtractedDocuments: { id: 'document-1' } }],
    ['no answer', null],
  ] as const) {
    it(`does not claim on ${name}`, async () => {
      assert.equal(await claimForClassifying(clientAnswering(answer).client, 'document-1', '2026-11-11T00:00:00.000Z'), false);
    });
  }

  it('writes the sort only while no family is picked (ruling 74)', async () => {
    const { requests, client } = clientAnswering({ updateExtractedDocuments: [] });
    const fields = {
      documentFamily: 'UNKNOWN',
      familyConfidence: 0.4,
      familySource: null,
      familyReason: 'UNSURE',
      familyMixedFromPage: null,
      familyNote: 'We couldn’t tell what kind of document this is. Pick its document family.',
      classifierLabel: 'investment.statement',
      classifierVersion: 'rules-v1.5-port',
    } as const;
    assert.equal(await writeClassification(client, 'document-1', fields), false);
    assert.deepEqual(requests, [
      { updateExtractedDocuments: { __args: { filter: { and: [{ id: { eq: 'document-1' } }, NOT_PICKED] }, data: fields }, id: true } },
    ]);
  });

  it('reads the words files’ labels and links, or nothing for an answer it cannot trust', async () => {
    const files = [{ label: 'page-0001-words.json', url: '/file/1' }, { label: 7, url: '/file/2' }];
    const answer = { extractedDocuments: { edges: [{ node: { pageWords: files } }] } };
    assert.deepEqual(await readPageWords(clientAnswering(answer).client, 'document-1'), [files[0]]);
    assert.equal(await readPageWords(clientAnswering({ extractedDocuments: { edges: [] } }).client, 'document-1'), undefined);
    assert.equal(await readPageWords(clientAnswering(null).client, 'document-1'), undefined);
  });

  it('takes a words file only when it was read whole', () => {
    const head = Buffer.from('{"words":[]}');
    assert.equal(wordsFileWhole({ sizeInBytes: head.length, head }), head);
    assert.throws(() => wordsFileWhole({ sizeInBytes: head.length + 1, head }), /not read whole/);
    assert.throws(() => wordsFileWhole({ head }), /not read whole/);
  });
});

describe('the sorting trigger (#521)', () => {
  const event = (after: Record<string, unknown>) =>
    ({ properties: { after: { id: 'document-1', ...after } } }) as unknown as Parameters<typeof classifyUpdatedDocument>[0];
  const ready = { status: 'PROCESSING', pagesReadAt: '2026-11-11T00:00:00.000Z', classifiedAt: null, documentFamily: 'UNKNOWN' };

  for (const [name, change] of [
    ['not PROCESSING', { status: 'READY' }],
    ['pages not read', { pagesReadAt: null }],
    ['pages read empty', { pagesReadAt: '' }],
    ['sorted already', { classifiedAt: '2026-11-10T00:00:00.000Z' }],
    ['a family picked', { documentFamily: 'T1' }],
  ] as const) {
    it(`does nothing for a document ${name}`, async () => {
      assert.equal(await classifyUpdatedDocument(event({ ...ready, ...change })), 'not_ready');
    });
  }
});
