import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { FAMILY_NOTES, familyNote, refusedPageNote } from '../family-note.ts';
import { type FamilyReason } from '../family.ts';

const REASONS: FamilyReason[] = ['UNSURE', 'MIXED', 'CHECKLIST', 'NOT_SUPPORTED', 'SIN_SHOWN', 'WORDS_UNREADABLE', 'FAILED'];

describe('the sentence a held document shows (#521 PR B)', () => {
  it('says plainly that the rules could not tell, in the words of the field a person edits', () => {
    assert.equal(familyNote('UNSURE', null), 'We couldn’t tell what kind of document this is. Pick its document family.');
  });

  it('names the page where the second document starts', () => {
    assert.equal(
      familyNote('MIXED', 3),
      'This file may hold two documents. The second starts on page 3. Pick the main one’s document family.',
    );
  });

  it('names the families we read, plainly, for a type we do not read and for a checklist (ruling 142)', () => {
    assert.equal(
      familyNote('NOT_SUPPORTED', null),
      'We don’t read this kind of document. Pick its document family if it’s a T1, T2 or notice of assessment (NOA).',
    );
    assert.equal(
      familyNote('CHECKLIST', null),
      'This looks like a checklist. Pick its document family if it’s a T1, T2 or notice of assessment (NOA).',
    );
  });

  it('says the file’s pages could not be read, not how (ruling 142)', () => {
    assert.equal(familyNote('WORDS_UNREADABLE', null), 'We couldn’t read this file’s pages, so we didn’t sort it. Upload it again.');
  });

  it('promises nothing and asks no one to know what we read', () => {
    for (const sentence of Object.values(FAMILY_NOTES)) {
      assert.ok(!/\byet\b|one we read|pages we read/.test(sentence), sentence);
    }
  });

  it('still reads as a sentence when no page is known', () => {
    assert.equal(familyNote('MIXED', null), 'This file may hold two documents. Pick the main one’s document family.');
  });

  it('has one sentence for every reason the step writes, each different', () => {
    assert.deepEqual(Object.keys(FAMILY_NOTES).sort(), [...REASONS].sort());
    assert.equal(new Set(REASONS.map((reason) => familyNote(reason, null))).size, REASONS.length);
  });

  it('writes whole sentences a person can act on: no code, no blank, no "null"', () => {
    for (const reason of REASONS) {
      for (const page of [null, 2]) {
        const sentence = familyNote(reason, page);
        assert.match(sentence, /^[A-Z].*\.$/, `${reason}: ${sentence}`);
        assert.ok(!/null|undefined|NaN|_|\{|\}/.test(sentence), `${reason}: ${sentence}`);
        assert.ok(!sentence.includes(reason), `${reason} names its own code`);
        assert.ok(sentence.length <= 140, `${reason} is ${sentence.length} characters`);
      }
    }
  });

  it('names a page only for two documents in one', () => {
    // #977: an unsure sort held on a refused page names that page too
    for (const reason of REASONS.filter((candidate) => candidate !== 'MIXED' && candidate !== 'UNSURE')) {
      assert.equal(familyNote(reason, 4), familyNote(reason, null), reason);
    }
  });

  it('names the refused page an unsure sort was held on (#977)', () => {
    assert.equal(familyNote('UNSURE', 4), refusedPageNote(4));
    assert.equal(familyNote('UNSURE', 4), 'Page 4 couldn’t be used, so we can’t tell what this file is. Pick its document family.');
    assert.equal(familyNote('UNSURE', null), FAMILY_NOTES.UNSURE);
  });
});
