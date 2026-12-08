import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import {
  attachPromiseWords,
  beforeAttachRows,
  dayWords,
  documentKindWord,
  fillValueWords,
  introWords,
  lastNameHintWords,
  LEVEL_WORDS,
  matchedWords,
  OUTCOME_WORDS,
  comparableName,
  POSSIBLE_WHY_WORDS,
  POSSIBLE_WORDS,
  possibleWhy,
  REFUSAL_WORDS,
  refusalWords,
  savedTitleWords,
  savedWords,
  startsWithWords,
} from '../attach-words.ts';
import { type FillRow } from '../handle-person-request.ts';
import { normalizeFullName } from '../approved-person-values.ts';

// Synthetic only: the mockup's made-up names.
const row = (field: FillRow['field'], outcome: FillRow['outcome']): FillRow => ({ field, now: null, onDocument: null, outcome });

describe('the words of the "Who is this for?" box (#676)', () => {
  it('every refusal the three person routes can answer has a title and a sentence that says what to do', () => {
    const source = readFileSync(new URL('../handle-person-request.ts', import.meta.url), 'utf8');
    // the codes the routes answer: every refused(route, '…') call and every member of the answer types
    const notes = ['date_of_birth_differs', 'email_differs', 'person_not_updated', 'sin_fingerprint_not_stored'];
    const written = [...source.matchAll(/refused\([A-Za-z_.]+, '([a-z_]+)'\)/g), ...source.matchAll(/^\s+\| '([a-z_]+)'/gm)].map((found) => found[1]);
    const codes = new Set(written.filter((code) => !notes.includes(code)));
    for (const passedThrough of ['no_name', 'date_of_birth_unreadable']) codes.add(passedThrough);
    codes.add('link_unknown');
    assert.ok(codes.size >= 16, [...codes].join(','));
    for (const code of codes) assert.ok(code in REFUSAL_WORDS, `no words for ${code}`);
    for (const [code, words] of Object.entries(REFUSAL_WORDS)) {
      assert.ok(words.title.length > 0 && words.body.endsWith('.'), code);
      // never the raw code, never a SIN-shaped run
      assert.ok(!`${words.title} ${words.body}`.includes(code) && !/[0-9]/.test(`${words.title} ${words.body}`), code);
    }
    assert.deepEqual(refusalWords('sin_conflict'), REFUSAL_WORDS.sin_conflict);
    assert.equal(refusalWords('a_code_from_a_newer_server').body, 'Nothing was saved. Reload the page and try again.');
    assert.equal(refusalWords(undefined).title, 'That didn’t go through');
  });

  // #962: a notice has one name field, so the sentence names no first or last name.
  it('asks for the name to be approved in words that fit a return and a notice', () => {
    assert.deepEqual(refusalWords('no_name'), { title: 'No approved name', body: 'Approve the name on this document first. Suggestions appear once it’s approved.' });
  });

  it('says how sure a suggestion is and what is the same, in words', () => {
    assert.deepEqual(LEVEL_WORDS, { strong: 'Same person', likely: 'Likely' });
    assert.equal(matchedWords(['sin', 'fullName', 'dateOfBirth']), 'Same SIN · same name · same date of birth');
    assert.equal(matchedWords(['fullName', 'dateOfBirth', 'email']), 'Same name · same date of birth · same email');
  });

  it('names the document and writes a day the way the mockup does; a day it can’t read is left as it is', () => {
    assert.deepEqual(['T1', 'NOA', 'TAX_FORM', 'T2', null].map(documentKindWord), ['return', 'notice', 'slip', 'document', 'document']);
    assert.equal(dayWords('1981-03-14'), '14 Mar 1981');
    assert.equal(dayWords('1981-03-04T00:00:00.000Z'), '4 Mar 1981');
    assert.equal(dayWords('1981-13-04'), '1981-13-04');
    assert.equal(dayWords('sometime'), 'sometime');
    assert.equal(fillValueWords('dateOfBirth', '1981-03-14'), '14 Mar 1981');
    assert.equal(fillValueWords('email', null), 'Empty');
    assert.equal(fillValueWords('name', 'Maya Lindqvist'), 'Maya Lindqvist');
  });

  it('the intro says who the document names and that nothing is attached yet', () => {
    const compared = { sinCompared: true, hasDateOfBirth: true, complete: true };
    assert.equal(
      introWords({ kind: 'return', name: 'Maya Lindqvist', dateOfBirth: '1981-03-14', matches: 2, compared }),
      'This return names Maya Lindqvist, born 14 Mar 1981. 2 of your clients fit. Nothing is attached until you choose.',
    );
    assert.equal(introWords({ kind: 'return', name: 'Maya Lindqvist', dateOfBirth: null, matches: 1, compared }), 'This return names Maya Lindqvist. 1 of your clients fits. Nothing is attached until you choose.');
    assert.equal(
      introWords({ kind: 'notice', name: 'Tomas Okafor', dateOfBirth: '1975-06-10', matches: 0, compared }),
      'This notice names Tomas Okafor, born 10 Jun 1975. No client has this SIN on file, and no client has this name and date of birth.',
    );
  });

  // CR-1 finding B: a check that did not run must not read as a check that found nothing.
  it('with nobody suggested, it claims only the checks that ran', () => {
    const nobody = (compared: { sinCompared: boolean; hasDateOfBirth: boolean; complete: boolean }) =>
      introWords({ kind: 'notice', name: 'Tomas Okafor', dateOfBirth: null, matches: 0, compared }).replace('This notice names Tomas Okafor. ', '');
    assert.equal(nobody({ sinCompared: true, hasDateOfBirth: false, complete: true }), 'No client has this SIN on file. Names weren’t compared, because this notice has no approved date of birth.');
    assert.equal(nobody({ sinCompared: false, hasDateOfBirth: true, complete: true }), 'No client has this name and date of birth. The SIN wasn’t compared.');
    assert.equal(nobody({ sinCompared: false, hasDateOfBirth: false, complete: true }), 'Your clients weren’t compared: the SIN wasn’t compared, and this notice has no approved date of birth.');
    assert.equal(
      nobody({ sinCompared: true, hasDateOfBirth: true, complete: false }),
      'None of the clients that were compared has this SIN on file, and none of them has this name and date of birth.',
    );
    // NEGATIVE: a SIN claim only when a SIN was compared, a name claim only with a date of birth, "No client" only for a whole list
    for (const sinCompared of [true, false]) {
      for (const hasDateOfBirth of [true, false]) {
        for (const complete of [true, false]) {
          const words = nobody({ sinCompared, hasDateOfBirth, complete });
          assert.equal(/has this SIN/.test(words), sinCompared, words);
          assert.equal(/has this name and date of birth/.test(words), hasDateOfBirth, words);
          if (!complete) assert.doesNotMatch(words, /No client|no client/, words);
        }
      }
    }
  });

  it('a SIN refusal names the client it is about, when the box knows the name', () => {
    assert.deepEqual(refusalWords('sin_conflict', 'Maya Lindqvist'), {
      title: 'Maya Lindqvist holds a different SIN',
      body: 'This document’s SIN doesn’t match theirs. Pick another client or create a new one.',
    });
    assert.deepEqual(refusalWords('sin_conflict', ''), REFUSAL_WORDS.sin_conflict);
    // the name goes only where the refusal is about a client's SIN
    assert.deepEqual(refusalWords('still_reading', 'Maya Lindqvist'), REFUSAL_WORDS.still_reading);
  });

  it('a shared last name is worded as a hint, below the two real levels', () => {
    assert.deepEqual(POSSIBLE_WORDS, { level: 'Possible', why: 'Same last name only' });
    assert.ok(!Object.values(LEVEL_WORDS).includes(POSSIBLE_WORDS.level));
  });

  // walkthrough 11-25: Alex Sample made by hand has no date of birth, so the same full name can't be
  // Likely (#531) and he falls to the last-name list, which said "Same last name only". Words only.
  describe('a last-name hint says why it is listed', () => {
    const alex = { firstName: 'Alex', lastName: 'Sample' };
    it('the same full name with no date of birth to compare says so', () => {
      assert.equal(possibleWhy('Alex Sample', true, { ...alex, dateOfBirth: null }), 'nameNoDateOfBirth');
      assert.equal(possibleWhy('Alex Sample', false, { ...alex, dateOfBirth: '1980-01-01' }), 'nameNoDateOfBirth');
      assert.equal(possibleWhy('SAMPLE, alex', true, { ...alex, dateOfBirth: '  ' }), 'nameNoDateOfBirth');
      assert.equal(POSSIBLE_WHY_WORDS[possibleWhy('Alex Sample', true, { ...alex, dateOfBirth: null })], 'Same name · no date of birth to compare');
    });
    it('only the last name the same keeps “Same last name only”', () => {
      assert.equal(possibleWhy('Alex Sample', true, { firstName: 'Jordan', lastName: 'Sample', dateOfBirth: null }), 'lastName');
      assert.equal(possibleWhy('Alex Sample', false, { firstName: '', lastName: 'Sample' }), 'lastName');
      assert.equal(possibleWhy('', false, { firstName: '', lastName: '' }), 'lastName');
      assert.equal(POSSIBLE_WHY_WORDS.lastName, 'Same last name only');
      assert.equal(POSSIBLE_WHY_WORDS.lastName, POSSIBLE_WORDS.why);
    });
    it('the same full name with both dates of birth (so they differ) never says there is none to compare', () => {
      assert.equal(possibleWhy('Alex Sample', true, { ...alex, dateOfBirth: '1980-01-01' }), 'nameOtherDateOfBirth');
      assert.equal(POSSIBLE_WHY_WORDS.nameOtherDateOfBirth, 'Same name · different date of birth');
    });
    it('names are compared the way the server compares them', () => {
      // for (const name of ['Alex Sample', 'SAMPLE, alex', 'Élodie  Dubé-Roy', "O'Neil Ann", '', ' . ']) assert.equal(comparableName(name), normalizeFullName(name), name);
      // CR-2 P3-1: a sample for each step: accents, case, hyphens, apostrophes (straight and curly), spaces, order, digits
      const names = ['Alex Sample', 'SAMPLE, alex', 'Élodie  Dubé-Roy', "O'Neil Ann", '', ' . ', 'José Núñez', 'JOSÉ NÚÑEZ', 'Anne-Marie   O’Neil', "d'Arcy\tSMITH", 'Zoë Saldaña-Pérez', 'Ng  Lee  Ng', 'Mary-Ann', 'mary ann', 'Ångström Øre', 'Smith Jr. 3rd', 'Ｊｏｈｎ Ｄｏｅ'];
      for (const name of names) assert.equal(comparableName(name), normalizeFullName(name), name);
      // and the two bodies are the same, step for step
      const body = (source: string, name: string) => source.slice(source.indexOf(`export const ${name} = `)).split('\n').slice(1, 9).join('\n');
      const server = readFileSync(new URL('../approved-person-values.ts', import.meta.url), 'utf8');
      const screen = readFileSync(new URL('../attach-words.ts', import.meta.url), 'utf8');
      assert.equal(body(screen, 'comparableName'), body(server, 'normalizeFullName'));
    });
    it('the attach warning after picking such a client says the same', () => {
      const hint = lastNameHintWords('Alex Sample', false, 'nameNoDateOfBirth');
      assert.equal(hint.title, 'Same name, no date of birth to compare');
      assert.match(hint.body, /^Alex Sample is listed because the name is the same, but there is no date of birth to compare\. Check it is the same person first\.$/);
      assert.deepEqual(lastNameHintWords('Alex Sample', true), lastNameHintWords('Alex Sample', true, 'lastName'));
    });
    it('the box uses these words on the list and in the warning; the level and who is listed stay', () => {
      const box = readFileSync(new URL('../../components/who-is-this-for.tsx', import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, '');
      assert.match(box, /same: POSSIBLE_WHY_WORDS\[hintWhy\(person\)\],/);
      assert.match(box, /sure: <KitTag color="gray">\{POSSIBLE_WORDS\.level\}<\/KitTag>,/);
      assert.match(box, /const hint = lastNameHintWords\(step\.name, preview\.keepsSin, step\.why\);/);
      assert.match(box, /possibleWhy\(`\$\{loaded\.matches\.firstName\} \$\{loaded\.matches\.lastName\}`, loaded\.matches\.hasDateOfBirth,/);
      assert.doesNotMatch(box, /same: POSSIBLE_WORDS\.why/);
    });
  });

  // CR-1 finding J: keeping the SIN is the one change that turns a weak match into a strong one.
  it('the before-attach table has a SIN row exactly when the attach would keep the SIN, and never a value', () => {
    const rows = [row('name', 'same'), row('dateOfBirth', 'filled')];
    const kept = beforeAttachRows(rows, true);
    assert.deepEqual(kept[kept.length - 1], ['SIN', 'None on file', 'On this document', 'Kept to find this client next time, never shown']);
    assert.equal(kept.length, rows.length + 1);
    // NEGATIVE: no SIN row when the client already holds one or the document has none
    const notKept = beforeAttachRows(rows, false);
    assert.equal(notKept.length, rows.length);
    assert.ok(!notKept.some((cells) => cells[0] === 'SIN'));
    assert.ok(!kept.flat().some((cell) => /[0-9]/.test(cell)));
    assert.deepEqual(beforeAttachRows([row('email', 'kept')], false), [['Email', 'Empty', 'Not on this document', 'Different: client’s stays']]);
  });

  it('attaching on a last-name hint says so, and says what keeping the SIN will do', () => {
    const withSin = lastNameHintWords('Mara Lindqvist', true);
    assert.equal(withSin.title, 'Only the last name matches');
    assert.match(withSin.body, /^Mara Lindqvist is listed because the last name is the same\./);
    assert.match(withSin.body, /keeps this document’s SIN for them/);
    assert.doesNotMatch(lastNameHintWords('Mara Lindqvist', false).body, /SIN/);
    const box = readFileSync(new URL('../../components/who-is-this-for.tsx', import.meta.url), 'utf8');
    assert.match(box, /rows=\{beforeAttachRows\(preview\.rows, preview\.keepsSin\)\}/);
    assert.match(box, /\{step\.lastNameOnly && <KitCallout /);
    assert.match(box, /const lastNameOnly = possible\.shown\.some\(\(person\) => person\.id === chosen\.id\);/);
  });

  it('the saved line reports only what happened', () => {
    const rows = [row('name', 'same'), row('dateOfBirth', 'filled'), row('email', 'kept')];
    assert.equal(savedWords({ approvedValues: 32, taxYear: '2024', rows, notes: ['email_differs'] }), '32 approved values saved under tax year 2024. Date of birth filled in. Email kept as it was.');
    assert.equal(savedWords({ approvedValues: 1, taxYear: null, rows: [], notes: [] }), '1 approved value saved.');
    // NEGATIVE: a fill the server says did not land is not reported as filled in
    assert.equal(
      savedWords({ approvedValues: null, taxYear: '2024', rows, notes: ['person_not_updated', 'sin_fingerprint_not_stored'] }),
      'Email kept as it was. Some details couldn’t be filled in. Check the client’s page. The SIN couldn’t be kept to find this client next time.',
    );
    assert.equal(OUTCOME_WORDS.kept, 'Different: client’s stays');
  });

  it('before an attach it promises only the rule the server keeps, and names what will stay the client’s', () => {
    const promise = 'This return and its approved values go onto the client’s page. Nothing the client already has is overwritten.';
    assert.equal(attachPromiseWords('return', [row('name', 'same'), row('dateOfBirth', 'filled')]), promise);
    assert.equal(attachPromiseWords('return', [row('email', 'kept')]), `${promise} You can change the email on the client’s page afterwards.`);
    assert.equal(
      attachPromiseWords('return', [row('dateOfBirth', 'kept'), row('email', 'kept')]),
      `${promise} You can change the date of birth and the email on the client’s page afterwards.`,
    );
    assert.equal(startsWithWords('dateOfBirth', null), 'Stays empty');
    assert.equal(startsWithWords('dateOfBirth', '1981-03-14'), '14 Mar 1981');
    assert.equal(savedTitleWords('return', 'Maya Lindqvist'), 'This return is on Maya Lindqvist’s page');
    // a document found already attached on load: the box has no name to show, and invents none
    assert.equal(savedTitleWords('notice', null), 'This notice is on a client’s page');
    assert.equal(savedTitleWords('notice', ''), 'This notice is on a client’s page');
  });

  // The the product ruling (11-15): the box is built from Twenty's kit, never hand-drawn controls or literal colours.
  it('the box is built from the kit: no raw button, input or select, and no literal colour', () => {
    const box = readFileSync(new URL('../../components/who-is-this-for.tsx', import.meta.url), 'utf8');
    assert.doesNotMatch(box, /<(button|input|select|textarea)[\s>]/);
    assert.doesNotMatch(box, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
    for (const piece of ['Button', 'Input', 'KitTag', 'Avatar', 'Card', 'KitCallout', 'Skeleton', 'Heading', 'Text']) assert.match(box, new RegExp(`<${piece}[\\s.>]`), piece);
    assert.match(box, /openCommandConfirmationModal/);
    // CR-1 finding M: the kit's Callout greys its body under the contrast floor, so no screen
    // draws it directly; the one shared wrapper hands the body over in the secondary colour.
    const kit = readFileSync(new URL('../../components/kit-theme.tsx', import.meta.url), 'utf8');
    assert.doesNotMatch(box, /<Callout[\s>]|twenty-ui\/components\/feedback/);
    assert.match(kit, /<Callout\s+\{\.\.\.calloutProps\}\s+description=\{\s*description === undefined \|\| description === null \? undefined : \(\s*<Text render=\{<span \/>\} color="secondary">\s*\{description\}\s*<\/Text>/);
    assert.equal(kit.match(/<Callout[\s>]/g)?.length, 1);
    // CR-1 finding C: the kit's third-level text colour is under the contrast floor on the card
    assert.doesNotMatch(box, /tertiary/);
    // the product rule: every action has a visible edge, so no borderless button variant
    assert.doesNotMatch(box, /variant="(ghost|link|soft)"/);
    // #910's extras: each listed client can be opened, and a refused box can be asked again
    assert.match(box, /View client/);
    assert.match(box, /Check again/);
    // CR-1 note F: the saved line is the attach's own answer
    assert.match(box, /rows: answer\.fill/);
    // the server types come in as types only, so no server code reaches the browser bundle
    assert.match(box, /import type \{[^}]*\} from '..\/person-from-documents\/handle-person-request';/);
  });

  it('is safe for the browser bundle: it imports types only', () => {
    const source = readFileSync(new URL('../attach-words.ts', import.meta.url), 'utf8');
    for (const line of source.split('\n').filter((text) => text.startsWith('import'))) assert.match(line, /^import type /, line);
  });
});
