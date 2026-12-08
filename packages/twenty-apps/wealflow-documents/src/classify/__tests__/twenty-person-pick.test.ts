import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { readyToExtract } from '../../extract/twenty-extract-document.ts';
import { familyNote } from '../family-note.ts';
import { FAMILY_NOT_PICKED } from '../family-not-picked.ts';
import { pickFromEvent, recordPersonPick, recordUpdatedPick } from '../twenty-person-pick.ts';

// A person's pick of a document's family (#521 PR B, rulings 74 and 137): fakes only, no network.

const clientAnswering = (answer: unknown) => {
  const requests: unknown[] = [];
  const respond = async (request: never) => {
    requests.push(request);
    return answer;
  };
  return { requests, client: { mutation: respond } };
};

const SORTED_AT = '2026-11-11T00:00:00.000Z';
const HELD = {
  id: 'document-1',
  status: 'PROCESSING',
  classifiedAt: SORTED_AT,
  documentFamily: 'UNKNOWN',
  familySource: null,
  familyReason: 'UNSURE',
};

const properties = (before: Record<string, unknown>, after: Record<string, unknown>) => ({
  before: { ...HELD, ...before },
  after: { ...HELD, ...after },
  updatedFields: Object.keys(after),
});

describe('telling a person’s pick from the rules’ write (#521 PR B)', () => {
  for (const family of ['T1', 'NOA', 'T2']) {
    it(`takes a person setting ${family} on a held document as their pick`, () => {
      assert.deepEqual(pickFromEvent(properties({}, { documentFamily: family })), { documentId: 'document-1', family });
    });
  }

  it('does not take the rules’ own write, which sets its source with the family', () => {
    const rules = properties({}, { documentFamily: 'T1', familySource: 'RULES', familyReason: null, familyConfidence: 1 });
    assert.equal(pickFromEvent(rules), undefined);
  });

  it('takes a person changing a family the rules set', () => {
    const changed = properties({ documentFamily: 'T1', familySource: 'RULES' }, { documentFamily: 'NOA', familySource: 'RULES' });
    assert.deepEqual(pickFromEvent(changed), { documentId: 'document-1', family: 'NOA' });
  });

  it('takes a person putting a family back to UNKNOWN, with the sentence its reason gives (ruling 141)', () => {
    const back = properties({ documentFamily: 'T1', familySource: 'PERSON' }, { documentFamily: 'UNKNOWN', familySource: 'PERSON' });
    assert.deepEqual(pickFromEvent(back), {
      documentId: 'document-1',
      family: 'UNKNOWN',
      note: 'We couldn’t tell what kind of document this is. Pick its document family.',
    });
  });

  it('gives no sentence when a family the rules set is put back to UNKNOWN: there is no reason (N5)', () => {
    const back = properties(
      { documentFamily: 'T1', familySource: 'RULES', familyReason: null },
      { documentFamily: 'UNKNOWN', familySource: 'RULES', familyReason: null },
    );
    assert.deepEqual(pickFromEvent(back), { documentId: 'document-1', family: 'UNKNOWN' });
  });

  it('gives no sentence for a reason it does not know, even one an object inherits', () => {
    for (const familyReason of ['toString', 'SOMETHING_NEW', 7]) {
      const back = properties({ documentFamily: 'T1', familyReason }, { documentFamily: 'UNKNOWN', familyReason });
      assert.deepEqual(pickFromEvent(back), { documentId: 'document-1', family: 'UNKNOWN' }, String(familyReason));
    }
  });

  it('takes a family a person sets before the document is sorted, at upload (ruling 137)', () => {
    const upload = properties({ classifiedAt: null, familyReason: null }, { documentFamily: 'T1', classifiedAt: null, familyReason: null });
    assert.deepEqual(pickFromEvent(upload), { documentId: 'document-1', family: 'T1' });
  });

  it('does not take a rules-shaped write before the sort either', () => {
    const early = properties({ classifiedAt: null }, { documentFamily: 'T1', familySource: 'RULES', classifiedAt: null });
    assert.equal(pickFromEvent(early), undefined);
  });

  it('takes nothing from an update that leaves the family as it was', () => {
    assert.equal(pickFromEvent(properties({}, { name: 'renamed' })), undefined);
    assert.equal(pickFromEvent(properties({ documentFamily: null }, { documentFamily: 'UNKNOWN' })), undefined);
    assert.equal(pickFromEvent(properties({}, { documentFamily: 'UNKNOWN' })), undefined);
  });

  it('takes nothing from an event it cannot read', () => {
    for (const broken of [{}, { after: HELD }, { before: HELD }, { before: HELD, after: { ...HELD, id: 7, documentFamily: 'T1' } }]) {
      assert.equal(pickFromEvent(broken as never), undefined);
    }
  });
});

describe('recording a person’s pick', () => {
  it('marks the family a person’s and clears the sentence, only while that family is still set', async () => {
    const { requests, client } = clientAnswering({ updateExtractedDocuments: [{ id: 'document-1' }] });
    assert.equal(await recordPersonPick(client, { documentId: 'document-1', family: 'T1' }), true);
    assert.deepEqual(requests, [
      {
        updateExtractedDocuments: {
          __args: {
            filter: { and: [{ id: { eq: 'document-1' } }, { documentFamily: { in: ['T1'] } }] },
            data: { familySource: 'PERSON', familyNote: null },
          },
          id: true,
        },
      },
    ]);
  });

  it('writes the sentence again when a person puts the family back to UNKNOWN (ruling 141)', async () => {
    const { requests, client } = clientAnswering({ updateExtractedDocuments: [{ id: 'document-1' }] });
    await recordPersonPick(client, { documentId: 'document-1', family: 'UNKNOWN', note: 'A sentence.' });
    const data = (requests[0] as { updateExtractedDocuments: { __args: { data: unknown } } }).updateExtractedDocuments.__args.data;
    assert.deepEqual(data, { documentFamily: 'UNKNOWN', familySource: 'PERSON', familyNote: 'A sentence.' });
  });

  it('matches a reset the way the sort does, UNKNOWN or no family at all (ruling 145)', async () => {
    const { requests, client } = clientAnswering({ updateExtractedDocuments: [{ id: 'document-1' }] });
    await recordPersonPick(client, { documentId: 'document-1', family: 'UNKNOWN' });
    const filter = (requests[0] as { updateExtractedDocuments: { __args: { filter: unknown } } }).updateExtractedDocuments.__args.filter;
    assert.deepEqual(filter, { and: [{ id: { eq: 'document-1' } }, FAMILY_NOT_PICKED] });
    assert.deepEqual(FAMILY_NOT_PICKED, { or: [{ documentFamily: { in: ['UNKNOWN'] } }, { documentFamily: { is: 'NULL' } }] });
  });

  it('writes no sentence for a reset with no reason', async () => {
    const { requests, client } = clientAnswering({ updateExtractedDocuments: [{ id: 'document-1' }] });
    await recordPersonPick(client, { documentId: 'document-1', family: 'UNKNOWN' });
    const data = (requests[0] as { updateExtractedDocuments: { __args: { data: unknown } } }).updateExtractedDocuments.__args.data;
    assert.deepEqual(data, { documentFamily: 'UNKNOWN', familySource: 'PERSON' });
  });

  it('reports nothing recorded when the family changed again first', async () => {
    assert.equal(await recordPersonPick(clientAnswering({ updateExtractedDocuments: [] }).client, { documentId: 'd', family: 'T1' }), false);
    assert.equal(await recordPersonPick(clientAnswering(null).client, { documentId: 'd', family: 'T1' }), false);
  });

  it('writes nothing for the rules’ own write', async () => {
    const payload = { properties: properties({}, { documentFamily: 'T1', familySource: 'RULES' }) };
    assert.equal(await recordUpdatedPick(payload as never), 'not_a_pick');
  });
});

// A store that applies the pick's write only while its family guard holds, as Twenty's update-many does.
const storeOf = (record: Record<string, unknown>) => {
  const row = { ...record };
  // the update events the pick's own write sends back
  const followUps: Array<{ before: Record<string, unknown>; after: Record<string, unknown> }> = [];
  const client = {
    mutation: async (request: never) => {
      const args = (request as { updateExtractedDocuments: { __args: { filter: { and: Array<Record<string, { eq?: unknown; in?: unknown[] }>> }; data: Record<string, unknown> } } })
        .updateExtractedDocuments.__args;
      const holds = args.filter.and.every(function matches(clause: Record<string, unknown>): boolean {
        if (Array.isArray(clause.or)) return (clause.or as Array<Record<string, unknown>>).some(matches);
        const [field, test] = (Object.entries(clause)[0] ?? []) as [string, { eq?: unknown; in?: unknown[]; is?: string }];
        const value = row[field] ?? null;
        if (test?.is === 'NULL') return value === null;
        return test?.eq !== undefined ? value === test.eq : (test?.in ?? []).includes(value);
      });
      if (holds) {
        const before = { ...row };
        Object.assign(row, args.data);
        followUps.push({ before, after: { ...row } });
      }
      return { updateExtractedDocuments: holds ? [{ id: row.id }] : [] };
    },
  };
  // a person sets the family in the UI, then the trigger records it
  const personSets = async (family: string | null) => {
    const before = { ...row };
    row.documentFamily = family;
    const pick = pickFromEvent({ before, after: { ...row } });
    if (pick !== undefined) await recordPersonPick(client, pick);
  };
  const inView = () => row.documentFamily === 'UNKNOWN' && typeof row.familyReason === 'string' && row.familyReason !== '';
  return { row, personSets, inView, followUps };
};

describe('held, picked, then put back to UNKNOWN (ruling 141)', () => {
  const cases = [
    { reason: 'UNSURE', page: null },
    { reason: 'MIXED', page: 3 },
    { reason: 'SIN_SHOWN', page: null },
  ] as const;
  for (const { reason, page } of cases) {
    it(`brings a ${reason} document back to "Documents to sort" with its sentence`, async () => {
      const sentence = familyNote(reason, page);
      const store = storeOf({ ...HELD, familyReason: reason, familyMixedFromPage: page, familyNote: sentence });
      assert.equal(store.inView(), true);
      await store.personSets('T1');
      assert.equal(store.inView(), false);
      assert.equal(store.row.familyNote, null);
      await store.personSets('UNKNOWN');
      assert.equal(store.inView(), true);
      assert.equal(store.row.familySource, 'PERSON');
      assert.equal(store.row.familyNote, sentence);
    });
  }

  it('names the page again for two documents in one', async () => {
    const store = storeOf({ ...HELD, familyReason: 'MIXED', familyMixedFromPage: 3, familyNote: familyNote('MIXED', 3) });
    await store.personSets('NOA');
    await store.personSets('UNKNOWN');
    assert.equal(store.row.familyNote, 'This file may hold two documents. The second starts on page 3. Pick the main one’s document family.');
  });

  it('keeps a family the rules set, then put back, out of the view with no sentence (N5)', async () => {
    const store = storeOf({ ...HELD, documentFamily: 'T1', familySource: 'RULES', familyReason: null, familyNote: null });
    await store.personSets('UNKNOWN');
    assert.equal(store.inView(), false);
    assert.equal(store.row.familyNote, null);
    assert.equal(store.row.familySource, 'PERSON');
  });
});

describe('held, picked, then "No Document family" (ruling 145)', () => {
  for (const { reason, page } of [{ reason: 'UNSURE', page: null }, { reason: 'MIXED', page: 3 }] as const) {
    it(`brings a ${reason} document back to "Documents to sort" as UNKNOWN, with its sentence`, async () => {
      const sentence = familyNote(reason, page);
      const store = storeOf({ ...HELD, familyReason: reason, familyMixedFromPage: page, familyNote: sentence });
      await store.personSets('T1');
      await store.personSets(null);
      assert.equal(store.row.documentFamily, 'UNKNOWN');
      assert.equal(store.row.familySource, 'PERSON');
      assert.equal(store.row.familyNote, sentence);
      assert.equal(store.inView(), true);
    });
  }

  it('names the page again for two documents in one', async () => {
    const store = storeOf({ ...HELD, familyReason: 'MIXED', familyMixedFromPage: 12, familyNote: familyNote('MIXED', 12) });
    await store.personSets('NOA');
    await store.personSets(null);
    assert.equal(store.row.familyNote, 'This file may hold two documents. The second starts on page 12. Pick the main one’s document family.');
  });

  it('starts nothing with its own write: the follow-up is no pick and no read', async () => {
    const store = storeOf({ ...HELD, familyNote: familyNote('UNSURE', null) });
    await store.personSets('T1');
    await store.personSets(null);
    const reset = store.followUps[store.followUps.length - 1];
    assert.equal(reset?.before.documentFamily, null);
    assert.equal(reset?.after.documentFamily, 'UNKNOWN');
    assert.equal(pickFromEvent({ before: reset?.before, after: reset?.after }), undefined);
    assert.equal(readyToExtract(reset?.after as never), false);
    // UNKNOWN to UNKNOWN, as a reset of a document already UNKNOWN would send
    assert.equal(pickFromEvent({ before: reset?.after, after: reset?.after }), undefined);
  });

  it('puts a family the rules set, then cleared, back to UNKNOWN with no sentence (N5)', async () => {
    const store = storeOf({ ...HELD, documentFamily: 'T1', familySource: 'RULES', familyReason: null, familyNote: null });
    await store.personSets(null);
    assert.equal(store.row.documentFamily, 'UNKNOWN');
    assert.equal(store.row.familyNote, null);
    assert.equal(store.inView(), false);
  });
});
