import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { confirmTie, familiesFrom, undoTie, type TieRecord } from '../family-tie-rules.ts';

const NOW = '2026-11-13T10:00:00.000Z';

const tie = (over: Partial<TieRecord> = {}): TieRecord => ({
  id: 't1',
  status: 'SUGGESTED',
  kind: 'SPOUSE_OR_PARTNER',
  personId: 'a',
  relativeId: 'b',
  confirmedAt: null,
  ...over,
});

describe('confirmTie (#623)', () => {
  it('turns a suggestion into a confirmed tie with who and when', () => {
    assert.deepEqual(confirmTie(tie(), { memberId: 'm1', now: NOW }), {
      ok: true,
      update: { status: 'CONFIRMED', confirmedAt: NOW, confirmedById: 'm1' },
    });
  });

  it('refuses a tie that is already confirmed, so the first confirmation stays', () => {
    const result = confirmTie(tie({ status: 'CONFIRMED', confirmedAt: '2026-01-01T00:00:00.000Z' }), {
      memberId: 'm2',
      now: NOW,
    });
    assert.deepEqual(result, { ok: false, code: 'already_confirmed' });
  });

  it('refuses an undone tie: a new suggestion is needed, the history stays', () => {
    assert.deepEqual(confirmTie(tie({ status: 'UNDONE' }), { memberId: 'm1', now: NOW }), {
      ok: false,
      code: 'undone',
    });
  });

  it('refuses a tie with an empty side, or one that ties a person to themselves', () => {
    for (const bad of [{ personId: null }, { relativeId: '' }, { relativeId: 'a' }]) {
      const result = confirmTie(tie(bad), { memberId: 'm1', now: NOW });
      assert.equal(result.ok, false, JSON.stringify(bad));
    }
    assert.deepEqual(confirmTie(tie({ relativeId: 'a' }), { memberId: 'm1', now: NOW }), {
      ok: false,
      code: 'same_person',
    });
    assert.deepEqual(confirmTie(tie({ personId: null }), { memberId: 'm1', now: NOW }), {
      ok: false,
      code: 'person_missing',
    });
  });

  it('refuses when the server could not say who is confirming', () => {
    assert.deepEqual(confirmTie(tie(), { memberId: '  ', now: NOW }), { ok: false, code: 'no_member' });
  });
});

describe('undoTie (#623)', () => {
  it('undoes a suggested or a confirmed tie with a trimmed reason and keeps confirmedAt', () => {
    for (const status of ['SUGGESTED', 'CONFIRMED'] as const) {
      assert.deepEqual(undoTie(tie({ status }), { reason: '  Not his son  ', now: NOW }), {
        ok: true,
        update: { status: 'UNDONE', undoneAt: NOW, undoneReason: 'Not his son' },
      });
    }
  });

  it('needs a reason', () => {
    for (const reason of ['', '   ', null, undefined]) {
      assert.deepEqual(undoTie(tie(), { reason, now: NOW }), { ok: false, code: 'reason_missing' });
    }
  });

  it('refuses a tie that is already undone', () => {
    assert.deepEqual(undoTie(tie({ status: 'UNDONE' }), { reason: 'x', now: NOW }), {
      ok: false,
      code: 'already_undone',
    });
  });
});

describe('familiesFrom (#623)', () => {
  it('joins the people of confirmed ties into one family', () => {
    const families = familiesFrom([
      tie({ id: '1', status: 'CONFIRMED', personId: 'a', relativeId: 'b', confirmedAt: '2026-01-01T00:00:00Z' }),
      tie({ id: '2', status: 'CONFIRMED', personId: 'a', relativeId: 'c', kind: 'CHILD', confirmedAt: '2026-01-02T00:00:00Z' }),
    ]);
    assert.equal(families.length, 1);
    assert.deepEqual([...families[0].memberIds].sort(), ['a', 'b', 'c']);
  });

  it('counts only confirmed ties: suggested and undone ones make no family', () => {
    const families = familiesFrom([
      tie({ id: '1', status: 'SUGGESTED' }),
      tie({ id: '2', status: 'UNDONE', personId: 'c', relativeId: 'd' }),
    ]);
    assert.deepEqual(families, []);
  });

  it('an undone tie splits a family that it alone held together', () => {
    const confirmed = [
      tie({ id: '1', status: 'CONFIRMED', personId: 'a', relativeId: 'b', confirmedAt: '2026-01-01T00:00:00Z' }),
      tie({ id: '2', status: 'CONFIRMED', personId: 'b', relativeId: 'c', confirmedAt: '2026-01-02T00:00:00Z' }),
    ];
    assert.equal(familiesFrom(confirmed).length, 1);
    const after = familiesFrom([confirmed[0], { ...confirmed[1], status: 'UNDONE' }]);
    assert.equal(after.length, 1);
    assert.deepEqual([...after[0].memberIds].sort(), ['a', 'b']);
  });

  it('keeps two unrelated families apart', () => {
    const families = familiesFrom([
      tie({ id: '1', status: 'CONFIRMED', personId: 'a', relativeId: 'b', confirmedAt: '2026-01-01T00:00:00Z' }),
      tie({ id: '2', status: 'CONFIRMED', personId: 'x', relativeId: 'y', confirmedAt: '2026-01-02T00:00:00Z' }),
    ]);
    assert.equal(families.length, 2);
  });

  it('names one lead: the person of the earliest confirmed tie, the lowest id on a tie of times', () => {
    const [family] = familiesFrom([
      tie({ id: '2', status: 'CONFIRMED', personId: 'c', relativeId: 'a', kind: 'CHILD', confirmedAt: '2026-01-02T00:00:00Z' }),
      tie({ id: '1', status: 'CONFIRMED', personId: 'b', relativeId: 'a', confirmedAt: '2026-01-01T00:00:00Z' }),
    ]);
    assert.equal(family.leadId, 'b');
    const [same] = familiesFrom([
      tie({ id: '2', status: 'CONFIRMED', personId: 'z', relativeId: 'a', confirmedAt: '2026-01-01T00:00:00Z' }),
      tie({ id: '1', status: 'CONFIRMED', personId: 'm', relativeId: 'a', confirmedAt: '2026-01-01T00:00:00Z' }),
    ]);
    assert.equal(same.leadId, 'm');
  });

  it('skips a confirmed tie with an empty side and does not make a family of one person', () => {
    assert.deepEqual(
      familiesFrom([
        tie({ id: '1', status: 'CONFIRMED', personId: 'a', relativeId: null, confirmedAt: NOW }),
        tie({ id: '2', status: 'CONFIRMED', personId: 'a', relativeId: 'a', confirmedAt: NOW }),
      ]),
      [],
    );
  });

  it('is the same for any order of the input', () => {
    const ties = [
      tie({ id: '1', status: 'CONFIRMED', personId: 'a', relativeId: 'b', confirmedAt: '2026-01-01T00:00:00Z' }),
      tie({ id: '2', status: 'CONFIRMED', personId: 'c', relativeId: 'b', confirmedAt: '2026-01-02T00:00:00Z' }),
      tie({ id: '3', status: 'CONFIRMED', personId: 'x', relativeId: 'y', confirmedAt: '2026-01-03T00:00:00Z' }),
    ];
    assert.deepEqual(familiesFrom(ties), familiesFrom([...ties].reverse()));
  });
});
