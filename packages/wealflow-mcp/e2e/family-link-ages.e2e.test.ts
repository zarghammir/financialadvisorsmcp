// #1379 Family Link: ties the ages make impossible, and more relation words. What must never happen:
// - with both dates of birth on file: a parent younger than (or under 12 years older than) the child, or a spouse or
//   common-law partner under 16, offered or saved, on any path (the opener, the page's Link, the chat with no pages)
// - a date of birth shown in a refusal (ages only, as the Family page shows them)
// - a missing date of birth changing today's behaviour
// - a step, French or Farsi relation word, or "living together", not read; an unknown word read as a guess
// - a client whose name holds a French relation word ("Pere Holdings", "Mere Lee") hidden by the finder
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handlePageToolCall } from '../src/pages.ts';
import { handleToolCall, LINK_TOOL } from '../src/tools.ts';
import { FAMILY_LINK_TOOL, FAMILY_OPEN_TOOL, FAMILY_PAGE } from '../src/ui/pages/family.ts';
import { LINK_UNKNOWN_RELATION, linkFamily, PARENT_MIN_YEARS_OLDER, SPOUSE_MIN_AGE, type LinkAnswer, type LinkAsk } from '../src/pages-data/family-link.ts';
import { proposalFrom } from '../src/pages-data/edit.ts';
import { demoLinkedTies, nextDemoClientId, recordDemoClient, resetDemoCreated } from '../src/demo/created.ts';
import { recordDemoDetail, resetDemoEdits } from '../src/demo/edits.ts';
import { searchClients, memoryNameSource } from '../src/finder.ts';
import { secretFor } from '../src/page-key.ts';
import { DEMO_IDS } from '../src/ui/demo/client.ts';
import { contextFor, DEMO, fakeId, keyOf, STATE_DIR, withDemoEnv } from './page-harness.ts';
import type { WealFlowConfig } from '../src/config.ts';

const demoConfig = { demo: true, stateDir: STATE_DIR } as unknown as WealFlowConfig;
const secret = secretFor(STATE_DIR);
// a fixed day, so the ages said do not move: Amy Chen is 12, Ben Chen 9, Wei Chen 47
const TODAY = Date.parse('2026-12-09T12:00:00Z');
const link = (ask: LinkAsk, now = TODAY): Promise<LinkAnswer> => linkFamily(demoConfig, ask, { env: DEMO, secret, now });
const fresh = (): void => {
  resetDemoCreated();
  resetDemoEdits();
};
// a person made on the demo New client page, with a date of birth or without
const makePerson = (firstName: string, lastName: string, dateOfBirth?: string): string => {
  const id = nextDemoClientId();
  recordDemoClient({ kind: 'person', record: { id, name: { firstName, lastName }, city: 'Richmond', ...(dateOfBirth === undefined ? {} : { dateOfBirth }) }, made: { by: 'test', at: '2026-12-09T10:00:00Z' } });
  return id;
};
const noDate = (message: string): void => assert.ok(!/\d{4}-\d{2}|20[01]\d|19\d\d/.test(message), `no date of birth said: ${message}`);

test('#1379 the sweep rows: two children as spouses, a child as an older child\'s parent, either way round: refused, nothing saved', async () => {
  fresh();
  try {
    const cases: Array<[LinkAsk, string]> = [
      // FL26: Ben as Amy's spouse
      [{ client: 'Amy Chen', relative: 'Ben Chen', relation: 'spouse' }, 'Ben Chen is 9. A spouse or common-law partner must be at least 16. Nothing was changed.'],
      // FL36: Amy as Ben's mother (3 years older)
      [{ client: 'Ben Chen', relative: 'Amy Chen', relation: 'mother' }, 'Amy Chen is only 3 years older than Ben Chen. A parent must be at least 12 years older than their child. Nothing was changed.'],
      // the parent younger than the child, said as a child of the younger one
      [{ client: 'Ben Chen', relative: 'Amy Chen', relation: 'daughter' }, 'Ben Chen is not older than Amy Chen. A parent must be at least 12 years older than their child. Nothing was changed.'],
      [{ client: 'Amy Chen', relative: 'Ben Chen', relation: 'father' }, 'Ben Chen is not older than Amy Chen. A parent must be at least 12 years older than their child. Nothing was changed.'],
    ];
    for (const [ask, message] of cases) {
      const answer = await link(ask);
      assert.equal(answer.state, 'refused', JSON.stringify(ask));
      assert.equal(answer.message, message);
      assert.equal(answer.confirm, undefined, 'no confirm to save with');
      noDate(answer.message);
    }
    // an adult and a minor: the minor is named, whichever side
    const jun = makePerson('Jun', 'Park', '1990-01-01');
    assert.equal((await link({ client: jun, relative: 'Amy Chen', relation: 'wife' })).message, 'Amy Chen is 12. A spouse or common-law partner must be at least 16. Nothing was changed.');
    assert.equal((await link({ client: 'Amy Chen', relative: 'Jun Park', relation: 'partner' })).message, 'Amy Chen is 12. A spouse or common-law partner must be at least 16. Nothing was changed.');
    assert.deepEqual(demoLinkedTies(), []);
  } finally {
    fresh();
  }
});

test('#1379 the lines are exact: 12 years older is a parent, a day under is not; 16 today is a spouse, a day under is not', async () => {
  fresh();
  try {
    assert.deepEqual([PARENT_MIN_YEARS_OLDER, SPOUSE_MIN_AGE], [12, 16]);
    // Wei Chen was born 1979-03-14
    makePerson('Ana', 'Old', '1967-03-14');
    makePerson('Bea', 'Close', '1967-03-15');
    assert.equal((await link({ client: 'Wei Chen', relative: 'Ana Old', relation: 'mother' })).state, 'confirm');
    assert.equal((await link({ client: 'Wei Chen', relative: 'Bea Close', relation: 'mother' })).message, 'Bea Close is only 11 years older than Wei Chen. A parent must be at least 12 years older than their child. Nothing was changed.');
    makePerson('Cy', 'Sixteen', '2010-12-09');
    makePerson('Di', 'Fifteen', '2010-12-10');
    makePerson('Ed', 'Adult', '1990-05-05');
    assert.equal((await link({ client: 'Ed Adult', relative: 'Cy Sixteen', relation: 'spouse' })).state, 'confirm');
    assert.equal((await link({ client: 'Ed Adult', relative: 'Di Fifteen', relation: 'spouse' })).message, 'Di Fifteen is 15. A spouse or common-law partner must be at least 16. Nothing was changed.');
    // other dependant: no age line
    assert.equal((await link({ client: 'Ben Chen', relative: 'Ed Adult', relation: 'dependant' })).state, 'confirm');
  } finally {
    fresh();
  }
});

test('#1379 a date of birth missing: as before; set before the save: the save is refused (checked again at save time)', async () => {
  fresh();
  try {
    const mei = makePerson('Mei', 'Chen');
    const asked = { client: 'Amy Chen', relative: 'Mei Chen', relation: 'spouse' };
    const proposed = await link(asked);
    assert.equal(proposed.state, 'confirm', 'Mei has no date of birth: offered, as today');
    assert.equal(proposed.question, 'Link Mei Chen as Amy Chen’s spouse or common-law partner?');
    // Wei and Mei: one date missing, so no age line either way
    assert.equal((await link({ client: 'Wei Chen', relative: 'Mei Chen', relation: 'child' })).state, 'confirm');
    // the Edit page gives Mei a date of birth before Link is pressed: the save says no
    recordDemoDetail(mei, 'dateOfBirth', '2015-02-02', { by: 'test', at: '2026-12-09T11:00:00Z', was: '' });
    const saved = await link({ ...asked, confirm: proposed.confirm });
    assert.equal(saved.state, 'refused');
    assert.equal(saved.message, 'Mei Chen is 11. A spouse or common-law partner must be at least 16. Nothing was changed.');
    assert.deepEqual(demoLinkedTies(), []);
  } finally {
    fresh();
  }
});

test('#1379 every path refuses: the opener, the page\'s Link, and the chat with no pages', async () => {
  fresh();
  try {
    await withDemoEnv(true, async () => {
      const context = contextFor('http://127.0.0.1:9', true);
      const spouse = /^Ben Chen is \d+\. A spouse or common-law partner must be at least 16\. Nothing was changed\.$/;
      // the opener: the page opens on the refusal, no confirm
      const opened = await handlePageToolCall([FAMILY_PAGE], FAMILY_OPEN_TOOL, { client: 'Amy Chen', person: 'Ben Chen', relation: 'spouse' }, context);
      const proposal = (opened.structuredContent as { link?: LinkAnswer }).link;
      assert.match(proposal?.message ?? '', spouse);
      assert.equal(proposal?.confirm, undefined);
      assert.ok(!opened.content[0].text.includes('Only the page'), opened.content[0].text);
      // the page's Link: refused, and a confirm signed for that link (as if offered before) does not save it
      const pageToken = keyOf(opened);
      const fromPage = await handlePageToolCall([FAMILY_PAGE], FAMILY_LINK_TOOL, { clientId: DEMO_IDS.amy, relation: 'spouse', relative: DEMO_IDS.ben, pageToken }, context);
      assert.match((fromPage.structuredContent as LinkAnswer).message, spouse);
      const mother = await handlePageToolCall([FAMILY_PAGE], FAMILY_LINK_TOOL, { clientId: DEMO_IDS.ben, relation: 'parent', relative: DEMO_IDS.amy, pageToken }, context);
      assert.equal((mother.structuredContent as LinkAnswer).message, 'Amy Chen is only 3 years older than Ben Chen. A parent must be at least 12 years older than their child. Nothing was changed.');
      // the chat with no pages (LN18): no confirm code handed out, and a made-up one saves nothing
      const said = async (args: Record<string, unknown>) => JSON.parse((await handleToolCall(LINK_TOOL, args, context)).content[0].text) as Record<string, unknown>;
      const chat = await said({ client: 'Ben Chen', person: 'Amy Chen', relation: 'spouse' });
      assert.match(String(chat.message), /^Amy Chen is \d+\. A spouse or common-law partner must be at least 16\. Nothing was changed\.$/);
      assert.equal(chat.confirm, undefined);
      assert.equal((await said({ client: 'Ben Chen', person: 'Amy Chen', relation: 'spouse', confirm: 'yes' })).linked, false);
      assert.deepEqual(demoLinkedTies(), []);
    });
  } finally {
    fresh();
  }
});

test('#1379 relation words: step words as child or parent (the question says so), French, Farsi, "living together"; unknown words ask', async () => {
  fresh();
  try {
    makePerson('Mei', 'Chen');
    makePerson('Jun', 'Park');
    const parentWords = ['mère', 'Mere', 'père', 'pere', 'مادر', 'پدر'];
    const childWords = ['fils', 'fille', 'Fille', 'enfant', 'پسر', 'دختر', 'فرزند'];
    const spouseWords = ['conjoint', 'conjointe', 'époux', 'épouse', 'conjoint de fait', 'Conjointe de fait', 'living together', 'همسر', 'شوهر', 'زن'];
    for (const [words, relation, question] of [
      [parentWords, 'parent', 'Link Mei Chen as Wei Chen’s parent?'],
      [childWords, 'child', 'Link Mei Chen as Wei Chen’s child?'],
    ] as const) {
      for (const word of words) {
        const answer = await link({ client: 'Wei Chen', relative: 'Mei Chen', relation: word });
        assert.deepEqual([answer.relation, answer.question], [relation, question], word);
      }
    }
    for (const word of spouseWords) {
      const answer = await link({ client: 'Jun Park', relative: 'Mei Chen', relation: word });
      assert.deepEqual([answer.relation, answer.question], ['spouse', 'Link Mei Chen as Jun Park’s spouse or common-law partner?'], word);
    }
    const step: Array<[string, string]> = [
      ['stepdaughter', 'child (stepchild)'], ['stepson', 'child (stepchild)'], ['stepchild', 'child (stepchild)'], ['Step-Daughter', 'child (stepchild)'], ['step son', 'child (stepchild)'],
      ['stepmother', 'parent (step-parent)'], ['stepfather', 'parent (step-parent)'], ['stepparent', 'parent (step-parent)'], ['stepmom', 'parent (step-parent)'],
    ];
    for (const [word, said] of step) {
      const answer = await link({ client: 'Wei Chen', relative: 'Mei Chen', relation: word });
      assert.equal(answer.question, `Link Mei Chen as Wei Chen’s ${said}?`, word);
    }
    // the save says it too, and stores a child
    const proposed = await link({ client: 'Wei Chen', relative: 'Mei Chen', relation: 'stepdaughter' });
    const saved = await link({ client: 'Wei Chen', relative: 'Mei Chen', relation: 'stepdaughter', confirm: proposed.confirm });
    assert.equal(saved.message, 'Linked Mei Chen as Wei Chen’s child (stepchild). Demo: only the demo changed, nothing in WealFlow.');
    assert.deepEqual(demoLinkedTies().map((tie) => tie.kind), ['CHILD']);
    // the age line holds for step-relations too
    assert.equal((await link({ client: 'Ben Chen', relative: 'Amy Chen', relation: 'stepmother' })).message, 'Amy Chen is only 3 years older than Ben Chen. A parent must be at least 12 years older than their child. Nothing was changed.');
    // unknown words keep today's "say how they are related"
    for (const word of ['cousin', 'stepbrother', 'stepspouse', 'step', 'steps', 'belle-mère', 'together', 'living']) {
      assert.equal((await link({ client: 'Wei Chen', relative: 'Mei Chen', relation: word })).message, LINK_UNKNOWN_RELATION, word);
    }
  } finally {
    fresh();
  }
});

test('#1379 Edit: "living together" and "conjoint de fait" are Living common-law', () => {
  for (const said of ['living together', 'Living Together', 'conjoint de fait', 'Conjointe de fait']) {
    assert.deepEqual(proposalFrom({ maritalStatus: said }, 'person').details, { maritalStatus: 'Living common-law' }, said);
  }
});

test('#1379 a client whose name holds a French relation word is still found by its name', async () => {
  type Person = { id: string; name: { firstName: string; lastName: string } };
  const person = (tag: string, firstName: string, lastName: string): Person => ({ id: fakeId(tag), name: { firstName, lastName } });
  const MERE = person('6a000001', 'Mere', 'Lee');
  const ANN = person('6a000002', 'Ann', 'Lee');
  const FILS = person('6a000003', 'Paul', 'Fils');
  const companies = [{ id: fakeId('6c000001'), name: 'Pere Holdings' }, { id: fakeId('6c000002'), name: 'Fils Ltd' }, { id: fakeId('6c000003'), name: 'Dupont et Fils' }];
  // Mere Lee is Ann Lee's mother, so a relation reading could pull the tie in
  const source = memoryNameSource(() => [MERE, ANN, FILS], () => companies, async (id: string) => (id === ANN.id ? [{ relation: 'parent' as const, record: MERE }] : id === MERE.id ? [{ relation: 'child' as const, record: ANN }] : []));
  const names = async (asked: string): Promise<string[]> => (await searchClients(source, asked)).matches
    .map((one) => (one.kind === 'company' ? String(one.record.name) : `${(one.record.name as Person['name']).firstName} ${(one.record.name as Person['name']).lastName}`));
  assert.deepEqual(await names('Mere Lee'), ['Mere Lee']);
  assert.deepEqual(await names('Mère Lee'), ['Mere Lee']);
  assert.deepEqual(await names('Pere Holdings'), ['Pere Holdings']);
  assert.deepEqual(await names('Père Holdings'), ['Pere Holdings']);
  assert.ok((await names('Fils Ltd')).includes('Fils Ltd'));
  assert.deepEqual(await names('Dupont et Fils'), ['Dupont et Fils']);
  assert.deepEqual(await names('Paul Fils'), ['Paul Fils']);
  assert.ok((await names('Ann Lee')).includes('Ann Lee'));
});
