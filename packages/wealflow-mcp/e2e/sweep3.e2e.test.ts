// Chat pages sweep 3 (#1366), on the made-up demo family (Chen). Ways this could fail:
// - Edit reads "last year" as no year, or a typo year as "nothing matched" without naming the years on file
// - "common law" or a full province name is left out of Edit; a fix to "Nil" is not told to type 0
// - an Edit page opened for one client saves to another client
// - "Did you mean" stops at 3, misses Ben for "the chens" / "benjamin chen", or never offers the family page
// - relation words (wife, spouse, son) are read as names; "mr and mrs" offers a child
// - "chen hldgs" offers people, not the company; "wei chen, burnaby bc" reads BC as a name
// - a SIN or BN typed as the client says "No client matches that name" (as if no client had that SIN)
// - Match says nothing about the newest document already being on a client; the no-pages Match says its suggestion twice
// - a made-up Check answers line id says "no longer waiting"; "Not created" is said twice; a 9-digit phone gets no hint

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handlePageToolCall } from '../src/pages.ts';
import { handleToolCall } from '../src/tools.ts';
import { resetDemoEdits } from '../src/demo/edits.ts';
import { resetDemoCreated } from '../src/demo/created.ts';
import { resetDemoDecisions } from '../src/ui/demo/check.ts';
import { DEMO_CLIENT_SOURCE, DEMO_IDS } from '../src/ui/demo/client.ts';
import { EDIT_OPEN_TOOL, EDIT_OTHER_CLIENT, EDIT_PAGE, EDIT_SAVE_TOOL } from '../src/ui/pages/edit.ts';
import { MATCH_OPEN_TOOL, MATCH_PAGE } from '../src/ui/pages/match.ts';
import { FAMILY_OPEN_TOOL, FAMILY_PAGE } from '../src/ui/pages/family.ts';
import { CHECK_OPEN_TOOL, CHECK_PAGE } from '../src/ui/pages/check.ts';
import { NEW_CLIENT_OPEN_TOOL, NEW_CLIENT_PAGE, NEW_CLIENT_SAVE_TOOL } from '../src/ui/pages/new-client.ts';
import { loadEditForm, numberProblem, proposalFrom, relativeYear } from '../src/pages-data/edit.ts';
import { loadCheckList, NIL_IS_ZERO, NO_SUCH_LINE, NOT_WAITING, saveCheckDecisions } from '../src/pages-data/check.ts';
import { findOneClient, SIN_NOT_SEARCHED } from '../src/pages-data/client.ts';
import { loadMatch } from '../src/pages-data/match.ts';
import { similarClients } from '../src/pages-data/new-client.ts';
import { searchClients, SUGGESTION_LIMIT, memoryNameSource, type Relative } from '../src/finder.ts';
import { checkPageKey, issuePageKey } from '../src/page-key.ts';
import { contextFor, DEMO, fakeId, keyOf, NO_DEMO, startFakeCrm, withDemoEnv, type FakeData } from './page-harness.ts';
import type { WealFlowConfig } from '../src/config.ts';

const demoConfig = { demo: true } as unknown as WealFlowConfig;
const WEI = { kind: 'person' as const, id: DEMO_IDS.wei };
const fresh = (): void => {
  resetDemoEdits();
  resetDemoCreated();
  resetDemoDecisions();
};
const formFor = async (scope: { kind: 'person' | 'company'; id: string }, ask: Parameters<typeof loadEditForm>[2] = {}) => {
  const form = await loadEditForm(demoConfig, scope, ask, DEMO);
  assert.ok(form !== undefined, 'the demo client has an Edit form');
  return form;
};
const demoContext = () => contextFor('http://127.0.0.1:9', true);
const openText = async (page: typeof EDIT_PAGE, tool: string, args: Record<string, unknown>, showsPages = true): Promise<string> =>
  withDemoEnv(true, async () => String((await handlePageToolCall([page], tool, args, demoContext(), Date.now(), showsPages)).content[0].text));

// A run of digits shaped like a SIN or a BN, built here so no file holds one.
const nineDigits = (): string => ['1', '2', '3', '4', '5', '6', '7', '8', '9'].join('');

// ---- 1. Edit opener years ----

test('#1366 Edit: "last year" is the year before this one, said back; a typo year names the tax years on file', async () => {
  fresh();
  try {
    const now = new Date(2026, 11, 9);
    assert.equal(relativeYear('last year', now), '2025');
    assert.equal(relativeYear('previous tax year', now), '2025');
    assert.equal(relativeYear('this year', now), '2026');
    assert.equal(relativeYear('2025', now), null);
    const proposal = proposalFrom({ line: '15000', year: 'last year', value: '84,210' }, 'person', now);
    assert.deepEqual([proposal.ask.year, proposal.yearSaid], ['2025', 'last year']);
    const form = await formFor(WEI, proposal.ask);
    const asked = form.values.filter((value) => form.match.includes(value.factId));
    assert.ok(asked.length > 0 && asked.every((value) => value.code === '15000' && value.year === '2025'), 'line 15000 for 2025 is the one asked');
    assert.ok(!form.notes.some((note) => /No stored value matched/.test(note)));
    // through the opener: the year it was read as is said back
    const opened = await openText(EDIT_PAGE, EDIT_OPEN_TOOL, { client: 'Wei Chen', line: '15000', year: 'last year', value: '84,210' });
    assert.ok(opened.includes(`"last year" was read as ${new Date().getFullYear() - 1}.`), opened);

    const typo = await formFor(WEI, { line: '15000', year: '2205' });
    assert.ok(typo.notes.some((note) => note.startsWith('That year is not a tax year on file for Wei Chen. Tax years on file: 2025 and 2024.')), JSON.stringify(typo.notes));
    const typoText = await openText(EDIT_PAGE, EDIT_OPEN_TOOL, { client: 'Wei Chen', line: '15000', year: '2205', value: '84,210' });
    assert.ok(typoText.includes('That year is not a tax year on file for Wei Chen. Tax years on file: 2025 and 2024.'), typoText);
    assert.ok(!typoText.includes('No stored value matched'), typoText);
  } finally {
    fresh();
  }
});

// ---- 2. Edit words ----

test('#1366 Edit: "common law" is Living common-law; a province by its full name is its two letters', () => {
  for (const said of ['common law', 'Common-law', 'common law partner', 'commonlaw']) {
    assert.deepEqual(proposalFrom({ maritalStatus: said }, 'person').details, { maritalStatus: 'Living common-law' }, said);
  }
  const provinces: Array<[string, string]> = [['Quebec', 'QC'], ['Québec', 'QC'], ['ontario', 'ON'], ['British Columbia', 'BC'], ['Prince Edward Island', 'PE'], ['Newfoundland and Labrador', 'NL'], ['Yukon', 'YT']];
  for (const [said, code] of provinces) {
    assert.deepEqual(proposalFrom({ province: said }, 'company').details, { province: code }, said);
  }
});

test('#1366 Edit and Check answers: a fix to "Nil" is told that Nil means zero and to type 0', async () => {
  fresh();
  try {
    const form = await formFor(WEI, {});
    const money = form.values.find((value) => value.amount && !value.hidden);
    assert.ok(money !== undefined);
    assert.equal(numberProblem(money, 'Nil'), 'Nil on a CRA form means zero: type 0.');
    assert.equal(numberProblem(money, 'nil.'), 'Nil on a CRA form means zero: type 0.');
    const list = await loadCheckList(demoConfig, undefined, undefined, DEMO);
    const line = list.rows.find((row) => row.money)?.years[0];
    assert.ok(line !== undefined);
    assert.deepEqual(await saveCheckDecisions(demoConfig, [{ factId: line.factId, action: 'edit', value: 'NIL' }], DEMO), { saved: false, message: NIL_IS_ZERO, decided: [] });
  } finally {
    fresh();
  }
});

// ---- 3. Edit page key tied to the client ----

test('#1366 page key: a key carries the client it was opened for; a save for another client is refused', async () => {
  const secret = Buffer.alloc(32, 7);
  const now = 1_000_000;
  const uri = 'ui://wealflow/edit';
  const key = issuePageKey(secret, uri, now, { subject: 'person:wei' });
  assert.equal(checkPageKey(secret, key, uri, now, 'person:wei'), 'ok');
  assert.equal(checkPageKey(secret, key, uri, now, 'person:lin'), 'wrong client');
  assert.equal(checkPageKey(secret, key, uri, now, null), 'ok', 'a tool not bound to a client takes any client of the page');
  assert.equal(checkPageKey(secret, key, 'ui://wealflow/check', now, null), 'wrong page');
  assert.equal(checkPageKey(secret, key, uri, now + 31 * 60 * 1000, 'person:wei'), 'expired');
  assert.equal(checkPageKey(secret, `${key.slice(0, -1)}${key.endsWith('a') ? 'b' : 'a'}`, uri, now, 'person:wei'), 'bad signature');
  const short = issuePageKey(secret, uri, now, { subject: 'person:wei', ttlMs: 1000 });
  assert.deepEqual([checkPageKey(secret, short, uri, now + 999, 'person:wei'), checkPageKey(secret, short, uri, now + 999, 'person:lin'), checkPageKey(secret, short, uri, now + 1000, 'person:wei')], ['ok', 'wrong client', 'expired']);
  // a key with no client is still the plain page's key
  assert.equal(checkPageKey(secret, issuePageKey(secret, uri, now), uri, now), 'ok');

  fresh();
  try {
    await withDemoEnv(true, async () => {
      const context = demoContext();
      const opened = await handlePageToolCall([EDIT_PAGE], EDIT_OPEN_TOOL, { client: 'Ben Chen' }, context);
      const benCity = (await formFor({ kind: 'person', id: DEMO_IDS.ben })).details.find((detail) => detail.key === 'city');
      const weiCity = (await formFor(WEI, {})).details.find((detail) => detail.key === 'city');
      const cityTo = (was: string | undefined) => JSON.stringify({ details: [{ key: 'city', was: was ?? '', value: 'Delta' }] });
      const other = await handlePageToolCall([EDIT_PAGE], EDIT_SAVE_TOOL, { clientKind: 'person', clientId: DEMO_IDS.wei, changes: cityTo(weiCity?.value), pageToken: keyOf(opened) }, context);
      assert.equal(other.isError, true);
      assert.equal(String(other.content[0].text), EDIT_OTHER_CLIENT);
      assert.equal(EDIT_OTHER_CLIENT, 'This page was opened for another client; open Edit again.');
      const own = await handlePageToolCall([EDIT_PAGE], EDIT_SAVE_TOOL, { clientKind: 'person', clientId: DEMO_IDS.ben, changes: cityTo(benCity?.value), pageToken: keyOf(opened) }, context);
      assert.notEqual(String(own.content[0].text), EDIT_OTHER_CLIENT);
      assert.notEqual(own.isError, true, String(own.content[0].text));
      // Wei was not changed by the refused save
      assert.equal((await formFor(WEI, {})).details.find((detail) => detail.key === 'city')?.value, weiCity?.value);
    });
  } finally {
    fresh();
  }
});

// ---- 4. "Did you mean" offers ----

const offered = async (asked: string): Promise<string[]> => {
  const found = await findOneClient(DEMO_CLIENT_SOURCE, asked);
  if (found.found === 'pick') return found.matches.map((match) => match.name);
  if (found.found === 'none') return found.suggestions.map((match) => match.name);
  return [`open ${found.record.id}`];
};

test('#1366 offers: up to 5; "the chens" offers every Chen and the family page; "benjamin chen" offers Ben first', async () => {
  assert.equal(SUGGESTION_LIMIT, 5);
  const chens = await findOneClient(DEMO_CLIENT_SOURCE, 'the chens');
  assert.equal(chens.found, 'none');
  if (chens.found === 'none') {
    assert.deepEqual(chens.suggestions.map((match) => match.name).sort(), ['Amy Chen', 'Ben Chen', 'Chen Holdings Ltd', 'Lin Chen', 'Wei Chen']);
    assert.ok(chens.message.includes('To see the Chen family together, ask for the family of one of them.'), chens.message);
  }
  assert.equal((await offered('benjamin chen'))[0], 'Ben Chen');
  // a source with more than 5 close names offers 5
  const people = Array.from({ length: 8 }, (_, index) => ({ id: fakeId(`aaaa000${index}`), name: { firstName: `Zed${'abcdefgh'[index]}`, lastName: 'Quill' } }));
  const many = await searchClients(memoryNameSource(() => people, () => []), 'quilt');
  assert.equal(many.suggestions.length, 5);
});

test('#1366 offers: relation words go through the family links; "mr and mrs" offers the couple, never a child', async () => {
  assert.deepEqual(await offered("wei chen's wife"), ['Lin Chen']);
  assert.deepEqual(await offered('lin chen spouse'), ['Wei Chen']);
  assert.deepEqual(await offered('lin chen husband'), ['Wei Chen']);
  assert.deepEqual((await offered('son of wei chen')).sort(), ['Amy Chen', 'Ben Chen']);
  for (const couple of ['mr and mrs chen', 'Mrs. and Mr. Chen', 'mr & mrs chen', 'mr mrs chen']) {
    const names = await offered(couple);
    assert.deepEqual([...names].sort(), ['Lin Chen', 'Wei Chen'], couple);
  }
});

test('#1366 offers: company short forms match the company; a city or province after a comma is left out and said', async () => {
  for (const asked of ['chen hldgs', 'chen hldg', 'chen holdings', 'Chen Holdings Ltd.']) {
    const found = await findOneClient(DEMO_CLIENT_SOURCE, asked);
    assert.equal(found.found, 'one', asked);
    if (found.found === 'one') assert.equal(found.record.id, DEMO_IDS.holdings, asked);
  }
  const placed = await findOneClient(DEMO_CLIENT_SOURCE, 'wei chen, burnaby bc');
  assert.notEqual(placed.found, 'none');
  const names = placed.found === 'pick' ? placed.matches.map((match) => match.name) : placed.found === 'one' ? [placed.record.id] : [];
  assert.ok(!names.includes('Ben Chen'), 'BC is never read as Ben Chen');
  assert.ok(names.includes('Wei Chen') || names.includes(DEMO_IDS.wei), JSON.stringify(names));
  assert.deepEqual(placed.found === 'none' ? [] : placed.ignored, ['burnaby', 'bc']);
});

test('#1366 New client: a hyphenated surname holding an existing surname, with the same first name, is similar', async () => {
  assert.deepEqual((await similarClients(DEMO_CLIENT_SOURCE, 'Wei Chen-Wong')).similar.map((match) => match.name), ['Wei Chen']);
  assert.deepEqual((await similarClients(DEMO_CLIENT_SOURCE, 'Mei Chen-Wong')).similar.map((match) => match.name), []);
});

// ---- 5. SIN or BN typed as the client ----

test('#1366 a SIN or BN typed as the client: "WealFlow never searches by or shows a SIN", never "no client matches"', async () => {
  fresh();
  try {
    const sin = nineDigits();
    const spaced = [sin.slice(0, 3), sin.slice(3, 6), sin.slice(6)].join(' ');
    const bn = `${sin}RC0001`;
    await withDemoEnv(true, async () => {
      const context = demoContext();
      for (const typed of [sin, spaced, bn]) {
        const asks: Array<[string, Record<string, unknown>]> = [
          ['find_client', { query: typed }],
          ['document_status', { client: typed }],
          ['client_documents', { client: typed }],
          ['client_values', { client: typed, question: 'net income' }],
        ];
        for (const [tool, args] of asks) {
          const result = await handleToolCall(tool, args, context);
          const text = JSON.stringify(result);
          assert.ok(text.includes(SIN_NOT_SEARCHED), `${tool}: ${text}`);
          assert.ok(!text.includes('No client matches'), tool);
          assert.ok(!text.replace(/\D/g, ' ').split(' ').some((run) => run.length >= 9), `${tool} echoes no 9-digit run`);
        }
        // every opener a client is typed into (#1368 review)
        const openers: Array<[typeof EDIT_PAGE, string]> = [[FAMILY_PAGE, FAMILY_OPEN_TOOL], [EDIT_PAGE, EDIT_OPEN_TOOL], [CHECK_PAGE, CHECK_OPEN_TOOL]];
        for (const [page, tool] of openers) {
          const result = await handlePageToolCall([page], tool, { client: typed }, context);
          assert.equal(String(result.content[0].text), SIN_NOT_SEARCHED, tool);
        }
      }
    });
    assert.equal(SIN_NOT_SEARCHED, 'WealFlow never searches by or shows a SIN or business number (BN). Ask by name.');
  } finally {
    fresh();
  }
});

// ---- 6. Match words ----

test('#1366 Match: the newest document asked for is already filed: on whom first, then the ones on no client', async () => {
  fresh();
  try {
    await withDemoEnv(true, async () => {
      const noa = await loadMatch(demoConfig, { document: 'who is the noa for' }, DEMO);
      assert.equal(noa.view, 'list');
      if (noa.view === 'list') {
        assert.equal(noa.filed, 'That NOA 2025 is already on Wei Chen.');
        assert.deepEqual(noa.documents.map((document) => document.label), ['NOA 2024']);
      }
      const text = await openText(MATCH_PAGE, MATCH_OPEN_TOOL, { document: 'who is the noa for' });
      assert.ok(text.startsWith('Match page open. That NOA 2025 is already on Wei Chen. 1 document is on no client (NOA 2024).'), text);
      const t1 = await openText(MATCH_PAGE, MATCH_OPEN_TOOL, { document: 'match the newest T1' });
      assert.ok(t1.includes('Both T1 2025 documents are already filed: on Wei Chen and Lin Chen.'), t1);
      const noPages = await openText(MATCH_PAGE, MATCH_OPEN_TOOL, { document: 'match the newest T1' }, false);
      assert.ok(noPages.startsWith('Both T1 2025 documents are already filed: on Wei Chen and Lin Chen.'), noPages);
      // "the notice" alone still points at the one on no client
      assert.equal((await loadMatch(demoConfig, { document: 'the notice' }, DEMO)).view, 'document');
    });
  } finally {
    fresh();
  }
});

test('#1366 Match with no pages: "WealFlow suggests" is said once', async () => {
  fresh();
  try {
    const text = await openText(MATCH_PAGE, MATCH_OPEN_TOOL, { document: 'NOA 2024' }, false);
    assert.equal(text.split('WealFlow suggests Wei Chen').length - 1, 1, text);
    assert.ok(text.includes('This chat app shows no pages, so the advisor files it in WealFlow.'), text);
  } finally {
    fresh();
  }
});

// ---- 7. Small wording ----

test('#1366 Check answers: a made-up line id says "No waiting line has that id."; a decided line still says no longer waiting', async () => {
  fresh();
  try {
    const madeUp = 'f00dfeed-0000-4000-8000-00000000abcd';
    assert.deepEqual(await saveCheckDecisions(demoConfig, [{ factId: madeUp, action: 'approve' }], DEMO), { saved: false, message: NO_SUCH_LINE, decided: [] });
    assert.deepEqual(await saveCheckDecisions(demoConfig, [{ factId: madeUp, action: 'edit', value: '10' }], DEMO), { saved: false, message: NO_SUCH_LINE, decided: [] });
    assert.equal(NO_SUCH_LINE, 'No waiting line has that id. Nothing was changed.');
    const list = await loadCheckList(demoConfig, undefined, undefined, DEMO);
    const real = list.rows[0].years[0].factId;
    assert.equal((await saveCheckDecisions(demoConfig, [{ factId: real, action: 'approve' }], DEMO)).saved, true);
    assert.deepEqual(await saveCheckDecisions(demoConfig, [{ factId: real, action: 'approve' }], DEMO), { saved: false, message: NOT_WAITING, decided: [] });
  } finally {
    fresh();
  }
});

test('#1366 New client: "Not created" is said once; a phone one digit short hears that a phone needs 10 digits', async () => {
  fresh();
  try {
    await withDemoEnv(true, async () => {
      const context = demoContext();
      const opened = await handlePageToolCall([NEW_CLIENT_PAGE], NEW_CLIENT_OPEN_TOOL, { firstName: 'Ann' }, context);
      const refused = await handlePageToolCall([NEW_CLIENT_PAGE], NEW_CLIENT_SAVE_TOOL, { clientKind: 'person', client: JSON.stringify({ fields: { firstName: 'Ann' }, seen: [] }), pageToken: keyOf(opened) }, context);
      const text = String(refused.content[0].text);
      assert.equal(text.split('Not created').length - 1, 1, text);
      const phone = ['604', '555', '019'].join('-');
      const short = await handlePageToolCall([NEW_CLIENT_PAGE], NEW_CLIENT_SAVE_TOOL, { clientKind: 'person', client: JSON.stringify({ fields: { firstName: 'Ann', lastName: 'Lee', phone }, seen: [] }), pageToken: keyOf(opened) }, context);
      const shortText = String(short.content[0].text);
      assert.ok(/if this is a phone number, it needs 10 digits/i.test(shortText), shortText);
      const openerText = await openText(NEW_CLIENT_PAGE, NEW_CLIENT_OPEN_TOOL, { firstName: 'Ann', phone });
      assert.ok(openerText.includes('Phone (it looked like a SIN; if it is a phone number, it needs 10 digits)'), openerText);
    });
  } finally {
    fresh();
  }
});

// ---- #1368 review: relation words read only in a relation's shape; never hide a real client ----

type Person = { id: string; name: { firstName: string; lastName: string } };
const person = (tag: string, firstName: string, lastName: string): Person => ({ id: fakeId(tag), name: { firstName, lastName } });
// a made-up firm, built here: surnames that are relation words, a "Sons" company, and a family with more than 5 Quills
const SON_MIN = person('5a000001', 'Min', 'Son');
const SON_JI = person('5a000002', 'Ji', 'Son');
const KATE = person('5a000003', 'Kate', 'Partner');
const JOHN = person('5a000004', 'John', 'Smith');
const JANE = person('5a000005', 'Jane', 'Smith');
const AMY_SMITH = person('5a000006', 'Amy', 'Smith');
// a married couple surnamed Husband: "Ann Husband" names Ann, never her spouse
const ANN_HUSBAND = person('5a000007', 'Ann', 'Husband');
const TOM_HUSBAND = person('5a000008', 'Tom', 'Husband');
const QUILLS = ['Ada', 'Cy', 'Dee', 'Eli', 'Fay', 'Gus', 'Ann', 'Bob'].map((first, index) => person(`5b00000${index}`, first, 'Quill'));
const [ANN_QUILL, BOB_QUILL] = QUILLS.slice(-2);
const FIRM_PEOPLE = [SON_MIN, SON_JI, KATE, JOHN, JANE, AMY_SMITH, ANN_HUSBAND, TOM_HUSBAND, ...QUILLS];
const FIRM_COMPANIES = [{ id: fakeId('5c000001'), name: 'Smith Sons Ltd' }];
const FIRM_TIES: Array<[Person, Person, 'spouse' | 'child']> = [
  [JOHN, JANE, 'spouse'], [JOHN, AMY_SMITH, 'child'], [ANN_HUSBAND, TOM_HUSBAND, 'spouse'], [JANE, AMY_SMITH, 'child'],
  [ANN_QUILL, BOB_QUILL, 'spouse'], [ANN_QUILL, QUILLS[0], 'child'], [BOB_QUILL, QUILLS[0], 'child'],
];
const firmRelatives = async (personId: string): Promise<Relative[]> => FIRM_TIES.flatMap(([one, other, relation]): Relative[] => {
  if (one.id === personId) return [{ relation, record: other }];
  if (other.id === personId) return [{ relation: relation === 'child' ? 'parent' as const : relation, record: one }];
  return [];
});
const FIRM = memoryNameSource(() => FIRM_PEOPLE, () => FIRM_COMPANIES, firmRelatives);
const firmNames = async (asked: string): Promise<{ matches: string[]; suggestions: string[] }> => {
  const found = await searchClients(FIRM, asked);
  const nameOf = (candidate: { kind: string; record: Record<string, unknown> }): string => candidate.kind === 'company'
    ? String(candidate.record.name)
    : `${(candidate.record.name as Person['name']).firstName} ${(candidate.record.name as Person['name']).lastName}`;
  return { matches: found.matches.map(nameOf), suggestions: found.suggestions.map(nameOf) };
};

test('#1368 review: a surname that is a relation word, or a "Sons" company, is still found by its name', async () => {
  assert.deepEqual(await firmNames('Min Son'), { matches: ['Min Son'], suggestions: [] });
  assert.deepEqual(await firmNames('Ji Son'), { matches: ['Ji Son'], suggestions: [] });
  assert.deepEqual(await firmNames('Kate Partner'), { matches: ['Kate Partner'], suggestions: [] });
  assert.deepEqual((await firmNames('Smith Sons')).matches, ['Smith Sons Ltd']);
  assert.deepEqual((await firmNames('Smith & Sons')).matches, ['Smith Sons Ltd']);
  // the words name a client word for word: that client, even in a relation's shape
  assert.deepEqual(await firmNames('Ann Husband'), { matches: ['Ann Husband'], suggestions: [] });
  // a relation word not in a relation's shape is a name word: "Sons" after John Smith is not his child
  assert.ok(!(await firmNames('John Smith Sons')).suggestions.includes('Amy Smith'));
  // the relation shapes still read through the ties
  assert.deepEqual(await firmNames("john smith's wife"), { matches: [], suggestions: ['Jane Smith'] });
  assert.deepEqual(await firmNames('wife of john smith'), { matches: [], suggestions: ['Jane Smith'] });
  assert.deepEqual(await firmNames('jane smith husband'), { matches: [], suggestions: ['John Smith'] });
  assert.deepEqual(await firmNames("john smith's son"), { matches: [], suggestions: ['Amy Smith'] });
  // a relation with no tie offers no one through ties: the search goes on as before (Kate is found, not hidden)
  assert.deepEqual((await firmNames('kate partner spouse')).suggestions.includes('Kate Partner') || (await firmNames('kate partner spouse')).matches.includes('Kate Partner'), true);
});

test('#1368 review: "mr and mrs" finds the couple even with more than 5 people of that surname', async () => {
  assert.ok(QUILLS.length > 5);
  assert.deepEqual((await firmNames('mr and mrs quill')).suggestions.sort(), ['Ann Quill', 'Bob Quill']);
});

test('#1368 review: with the CRM, the "already filed" note reads newest first, caps the names, and is left out when one of that year is on no client', async () => {
  const people = Array.from({ length: 12 }, (_, index) => ({ id: fakeId(`e1${String(index).padStart(6, '0')}`), name: { firstName: `Pat${'abcdefghijkl'[index]}`, lastName: 'Example' }, city: 'Victoria' }));
  // older ones first in the store, more than one read takes, so a read in stored order would miss the newest
  const older = Array.from({ length: 60 }, (_, index) => ({ id: fakeId(`e2${String(index).padStart(6, '0')}`), documentFamily: 'T1', year: 2023, status: 'READY', pagesReadAt: '2026-11-01T09:00:00Z', personId: people[index % 12].id, companyId: null }));
  const newest = Array.from({ length: 24 }, (_, index) => ({ id: fakeId(`e3${String(index).padStart(6, '0')}`), documentFamily: 'T1', year: 2025, status: 'READY', pagesReadAt: '2026-12-01T09:00:00Z', personId: people[index % 12].id, companyId: null }));
  const data: FakeData = { people, companies: [], extractedDocuments: [...older, ...newest] };
  const crm = await startFakeCrm(data);
  try {
    await withDemoEnv(false, async () => {
      const config = contextFor(crm.url).config;
      const view = await loadMatch(config, { document: 'match the newest T1' }, NO_DEMO);
      assert.equal(view.view === 'list' ? view.filed : undefined, 'All 24 T1 2025 documents are already filed: on Pata Example, Patb Example, Patc Example and 9 more.');
      // the owners are read once per kind, not once per document
      assert.equal(crm.urls.filter((url) => url.startsWith('/rest/people')).length, 1);
      // more of the newest year than one read takes: said as "at least"
      data.extractedDocuments.push(...Array.from({ length: 40 }, (_, index) => ({ id: fakeId(`e5${String(index).padStart(6, '0')}`), documentFamily: 'T1', year: 2025, status: 'READY', pagesReadAt: '2026-12-01T09:00:00Z', personId: people[index % 12].id, companyId: null })));
      const many = await loadMatch(config, { document: 'match the newest T1' }, NO_DEMO);
      assert.equal(many.view === 'list' ? many.filed : undefined, 'At least 50 T1 2025 documents are already filed: on Pata Example, Patb Example, Patc Example and 9 more.');
      // one T1 2025 on no client, past that read: that is the answer, no "already filed" note
      data.extractedDocuments.push({ id: fakeId('e4000001'), documentFamily: 'T1', year: 2025, status: 'READY', pagesReadAt: '2026-12-02T09:00:00Z', personId: null, companyId: null });
      const loose = await loadMatch(config, { document: 'match the newest T1' }, NO_DEMO);
      assert.equal(loose.view === 'list' ? loose.filed : undefined, undefined);
    });
  } finally {
    await crm.stop();
  }
});

test('#1368 review: the CRM refusing a read the "already filed" note needs leaves the note out; the ones on no client still come back', async () => {
  const pat = { id: fakeId('e6000001'), name: { firstName: 'Pat', lastName: 'Example' }, city: 'Victoria' };
  const data: FakeData = { people: [pat], companies: [], extractedDocuments: [{ id: fakeId('e6000002'), documentFamily: 'T1', year: 2025, status: 'READY', personId: pat.id, companyId: null }, { id: fakeId('e6000003'), documentFamily: 'NOA', year: 2024, status: 'READY', personId: null, companyId: null }] };
  const crm = await startFakeCrm(data);
  await withDemoEnv(false, async () => {
    const config = contextFor(crm.url).config;
    assert.equal(((await loadMatch(config, { document: 'match the newest T1' }, NO_DEMO)) as { filed?: string }).filed, 'That T1 2025 is already on Pat Example.');
    delete (data as Partial<FakeData>).people; // the owner-name read now answers 400
    assert.deepEqual(await loadMatch(config, { document: 'match the newest T1' }, NO_DEMO), { ...(await loadMatch(config, {}, NO_DEMO)), message: 'No document on no client matches that. These are the ones on no client.' });
  }).finally(() => crm.stop());
});

test('#1368 review: a name after a comma that is also a province code stays a name when the words then name a client', async () => {
  const ON_CHEN = person('5d000001', 'On', 'Chen');
  const WEI_CHEN = person('5d000002', 'Wei', 'Chen');
  const source = memoryNameSource(() => [ON_CHEN, WEI_CHEN], () => []);
  const lastFirst = await searchClients(source, 'Chen, On');
  assert.deepEqual([lastFirst.matches.map((match) => match.record.id), lastFirst.ignored], [[ON_CHEN.id], []]);
  const named = await searchClients(source, 'On Chen, ON');
  assert.deepEqual([named.matches.map((match) => match.record.id), named.ignored], [[ON_CHEN.id], []]);
  // with no such client, the place is left out and said
  const placed = await searchClients(source, 'Wei Chen, On');
  assert.deepEqual([placed.matches.map((match) => match.record.id), placed.ignored], [[WEI_CHEN.id], ['On']]);
});
