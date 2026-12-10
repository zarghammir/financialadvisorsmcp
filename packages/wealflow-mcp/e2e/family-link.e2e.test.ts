// #1370 Link a person on the Family page, and from the chat. What must never happen:
// - a link saved without the advisor's confirm (the first ask saves nothing; a confirm only saves its own link)
// - a client linked to themselves, two clients merged, or a client made by a link
// - a link that already exists added again; a second spouse or partner for one person
// - a company linked as family; a SIN or business number typed as a name searched for
// - with the CRM: anything read or written before the shared CRM action list is in
// - the Family page not showing a demo link at once
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handlePageToolCall, listedTools, pageToolDefinitions } from '../src/pages.ts';
import { handleToolCall, LINK_TOOL, TOOLS } from '../src/tools.ts';
import { FAMILY_DATA_TOOL, FAMILY_LINK_TOOL, FAMILY_OPEN_TOOL, FAMILY_PAGE, LINK_LATE } from '../src/ui/pages/family.ts';
import {
  LINK_CONFIRM_EXPIRED,
  LINK_CONFIRM_OTHER,
  LINK_NOT_CONNECTED,
  LINK_OWNER_LATER,
  LINK_SELF,
  LINK_SIN_REFUSED,
  LINK_UNKNOWN_RELATION,
  linkFamily,
  type LinkAnswer,
  type LinkAsk,
} from '../src/pages-data/family-link.ts';
import { readFamilyTree } from '../src/pages-data/family.ts';
import { createdClients, demoLinkedTies, nextDemoClientId, recordDemoClient, resetDemoCreated } from '../src/demo/created.ts';
import { resetDemoEdits } from '../src/demo/edits.ts';
import { secretFor } from '../src/page-key.ts';
import { DEMO_CLIENT_SOURCE, DEMO_IDS } from '../src/ui/demo/client.ts';
import { findOneClient } from '../src/pages-data/client.ts';
import { answerData, contextFor, DEMO, keyOf, NO_DEMO, openerResult, runPage, sinForms, startFakeCrm, startStdio, STATE_DIR, withDemoEnv } from './page-harness.ts';
import type { WealFlowConfig } from '../src/config.ts';

const demoConfig = { demo: true, stateDir: STATE_DIR } as unknown as WealFlowConfig;
const secret = secretFor(STATE_DIR);
const link = (ask: LinkAsk, now = Date.now()): Promise<LinkAnswer> => linkFamily(demoConfig, ask, { env: DEMO, secret, now });
const fresh = (): void => {
  resetDemoCreated();
  resetDemoEdits();
};
// a client made on the demo New client page, outside the Chen family
const makeMei = (): string => {
  const id = nextDemoClientId();
  recordDemoClient({ kind: 'person', record: { id, name: { firstName: 'Mei', lastName: 'Chen' }, city: 'Richmond' }, made: { by: 'test', at: '2026-12-09T10:00:00Z' } });
  return id;
};
const treeWords = async (clientId: string): Promise<string[][]> =>
  (await readFamilyTree(demoConfig, clientId, DEMO)).rows.map((row) => row.members.map((member) => `${member.name} | ${member.relation}`));

test('#1370 the first ask saves nothing and names both clients; only its own confirm saves; the family shows the link at once', async () => {
  fresh();
  try {
    const mei = makeMei();
    const ask = { client: 'Wei Chen', relative: 'Mei Chen', relation: 'mother' };
    const proposed = await link(ask);
    assert.equal(proposed.state, 'confirm');
    assert.equal(proposed.question, 'Link Mei Chen as Wei Chen’s parent?');
    assert.equal(proposed.message, 'Link Mei Chen as Wei Chen’s parent? Nothing is saved until the advisor says yes.');
    assert.deepEqual(demoLinkedTies(), [], 'nothing saved on the first ask');
    // a confirm for another relation, a made-up one or an old one saves nothing, and asks again
    for (const [other, confirm, now, why] of [
      [{ ...ask, relation: 'child' }, proposed.confirm, Date.now(), LINK_CONFIRM_OTHER],
      [ask, 'yes', Date.now(), LINK_CONFIRM_OTHER],
      [ask, proposed.confirm, Date.now() + 6 * 60 * 1000, LINK_CONFIRM_EXPIRED],
    ] as const) {
      const again = await link({ ...other, confirm }, now);
      assert.equal(again.state, 'confirm');
      assert.ok(again.message.startsWith(why), again.message);
      assert.deepEqual([again.stale, again.expired], [why, why === LINK_CONFIRM_EXPIRED], 'the 5 minutes only when they are why');
      assert.deepEqual(demoLinkedTies(), []);
    }
    const saved = await link({ ...ask, confirm: proposed.confirm });
    assert.equal(saved.state, 'linked');
    assert.equal(saved.message, 'Linked Mei Chen as Wei Chen’s parent. Demo: only the demo changed, nothing in WealFlow.');
    assert.deepEqual(demoLinkedTies().map(({ kind, personId, relativeId }) => [kind, personId, relativeId]), [['PARENT', DEMO_IDS.wei, mei]]);
    // the Family page reads it at once: Mei is Wei's parent, a row above him
    assert.deepEqual((await treeWords(DEMO_IDS.wei))[0], ['Mei Chen | Parent']);
    assert.deepEqual((await treeWords(mei)).flat().slice(0, 2), ['Mei Chen | This client', 'Wei Chen | Child']);
    const mother = await findOneClient(DEMO_CLIENT_SOURCE, "wei chen's mother");
    assert.deepEqual(mother.found === 'none' ? mother.suggestions.map((one) => one.name) : mother.found, ['Mei Chen'], 'the finder reads the link');
    // nobody was made or merged: still the one client made above
    assert.deepEqual(createdClients('person').map((record) => record.id), [mei]);
    // the same confirm again: the link is there, and says so
    const twice = await link({ ...ask, confirm: proposed.confirm });
    assert.equal(twice.state, 'refused');
    assert.equal(twice.message, 'Mei Chen is already linked to Wei Chen as Wei’s parent. Nothing was changed.');
    assert.equal(demoLinkedTies().length, 1);
  } finally {
    fresh();
  }
});

test('#1370 never itself, an existing link says so (from either side), one spouse or partner per person, never a company', async () => {
  fresh();
  try {
    const mei = makeMei();
    const self = await link({ client: 'Wei Chen', relative: DEMO_IDS.wei, relation: 'child' });
    assert.equal(self.message, LINK_SELF);
    const amy = await link({ client: 'Wei Chen', relative: 'Amy Chen', relation: 'daughter' });
    assert.equal(amy.message, 'Amy Chen is already linked to Wei Chen as Wei’s child. Nothing was changed.');
    const reverse = await link({ client: 'Amy Chen', relative: 'Wei Chen', relation: 'parent' });
    assert.equal(reverse.message, 'Amy Chen is already linked to Wei Chen as Wei’s child. Nothing was changed.');
    const second = await link({ client: 'Wei Chen', relative: 'Mei Chen', relation: 'wife' });
    assert.equal(second.message, 'Wei Chen already has a spouse or partner linked (Lin Chen). A person has one spouse or partner. Nothing was changed.');
    const theirs = await link({ client: mei, relative: 'Lin Chen', relation: 'husband' });
    assert.equal(theirs.message, 'Lin Chen already has a spouse or partner linked (Wei Chen). A person has one spouse or partner. Nothing was changed.');
    const company = await link({ client: 'Wei Chen', relative: 'Chen Holdings Ltd', relation: 'child' });
    assert.equal(company.message, 'Chen Holdings Ltd is a company. Only a person is linked as family. Nothing was changed.');
    const owner = await link({ client: 'Wei Chen', relative: 'Chen Holdings Ltd', relation: 'owner' });
    assert.equal(owner.message, LINK_OWNER_LATER);
    for (const answer of [self, amy, reverse, second, theirs, company, owner]) assert.equal(answer.confirm, undefined, 'no confirm to save with');
    assert.deepEqual(demoLinkedTies(), []);
  } finally {
    fresh();
  }
});

test('#1370 the name goes through the finder: did you mean, several to pick, none offers New client and makes no one', async () => {
  fresh();
  try {
    const typo = await link({ client: 'Wei Chen', relative: 'Amy Chn', relation: 'child' });
    assert.equal(typo.state, 'refused');
    assert.ok(typo.message.startsWith('No client matches that name. Did you mean Amy Chen'), typo.message);
    assert.ok(typo.message.includes('to add someone new, use New client first'), typo.message);
    assert.equal(typo.newClient, true);
    assert.ok(typo.choices?.some((choice) => choice.name === 'Amy Chen'));
    const several = await link({ client: 'Wei Chen', relative: 'Chen', relation: 'child' });
    assert.equal(several.state, 'pick');
    assert.ok((several.choices?.length ?? 0) > 1);
    assert.ok(several.message.endsWith('Nothing was changed.'));
    const nobody = await link({ client: 'Wei Chen', relative: 'Zorblat Quisp', relation: 'child' });
    assert.equal(nobody.newClient, true);
    assert.deepEqual(createdClients('person'), [], 'a link never makes a client');
    assert.deepEqual(demoLinkedTies(), []);
  } finally {
    fresh();
  }
});

test('#1370 a SIN or business number typed as a name is refused and never searched; with the CRM nothing is read or written', async () => {
  const crm = await startFakeCrm({ people: [], companies: [], extractedDocuments: [] });
  try {
    const realConfig = { apiUrl: crm.url, stateDir: STATE_DIR } as unknown as WealFlowConfig;
    const business = `${sinForms()[0]}RT0001`;
    for (const typed of [...sinForms(), business]) {
      for (const config of [demoConfig, realConfig]) {
        const env = config === demoConfig ? DEMO : NO_DEMO;
        const asRelative = await linkFamily(config, { client: 'Wei Chen', relative: typed, relation: 'child' }, { env, secret });
        assert.equal(asRelative.message, LINK_SIN_REFUSED, typed);
        const asClient = await linkFamily(config, { client: typed, relative: 'Amy Chen', relation: 'child' }, { env, secret });
        assert.equal(asClient.message, LINK_SIN_REFUSED, typed);
      }
    }
    const real = await linkFamily(realConfig, { client: 'Wei Chen', relative: 'Amy Chen', relation: 'child' }, { env: NO_DEMO, secret });
    assert.equal(real.message, LINK_NOT_CONNECTED);
    assert.equal(real.message, 'Linking from the chat isn\'t connected yet. Nothing was changed.');
    assert.equal(crm.urls.length, 0, 'the CRM was never asked');
  } finally {
    await crm.stop();
  }
});

test('#1370 from the chat: the tool names both clients and the relation, and only a second call with its confirm saves', async () => {
  fresh();
  try {
    await withDemoEnv(true, async () => {
      const context = contextFor('http://127.0.0.1:9', true);
      makeMei();
      const said = async (args: Record<string, unknown>) => JSON.parse((await handleToolCall(LINK_TOOL, args, context)).content[0].text) as Record<string, unknown>;
      const ask = { client: 'Lin Chen', person: 'Mei Chen', relation: 'mother' };
      const first = await said(ask);
      assert.equal(first.linked, false);
      assert.ok(String(first.message).startsWith('Link Mei Chen as Lin Chen’s parent? Nothing is saved until the advisor says yes. When the advisor says yes, call link_family_member again'), String(first.message));
      assert.ok(!/[0-9a-f]{8}-[0-9a-f]{4}/.test(String(first.message)), 'no id in what the model is told');
      // confirming on its own with a made-up word saves nothing
      const madeUp = await said({ ...ask, confirm: 'yes' });
      assert.equal(madeUp.linked, false);
      assert.deepEqual(demoLinkedTies(), []);
      const second = await said({ ...ask, confirm: first.confirm });
      assert.equal(second.linked, true);
      assert.equal(second.message, 'Linked Mei Chen as Lin Chen’s parent. Demo: only the demo changed, nothing in WealFlow.');
      // the family opened from the chat right after names her
      const opened = await handlePageToolCall([FAMILY_PAGE], FAMILY_OPEN_TOOL, { client: 'Lin Chen' }, context);
      assert.ok(opened.content[0].text.startsWith('Chen family: Mei Chen (parent), Lin Chen (this client'), opened.content[0].text);
      const several = await said({ client: 'Wei Chen', person: 'Chen', relation: 'child' });
      assert.ok(Array.isArray(several.choices) && several.choices.length > 1);
    });
  } finally {
    fresh();
  }
});

test('#1370 the page tool: needs the page key, proposes, saves with the confirm; the data says whether linking can save here', async () => {
  fresh();
  try {
    await withDemoEnv(true, async () => {
      const context = contextFor('http://127.0.0.1:9', true);
      const mei = makeMei();
      const opened = await handlePageToolCall([FAMILY_PAGE], FAMILY_OPEN_TOOL, { clientId: DEMO_IDS.ben }, context);
      const pageToken = keyOf(opened);
      const keyless = await handlePageToolCall([FAMILY_PAGE], FAMILY_LINK_TOOL, { clientId: DEMO_IDS.ben, relation: 'dependant', relative: 'Mei Chen' }, context);
      assert.equal(keyless.isError, true);
      const ask = { clientId: DEMO_IDS.ben, relation: 'dependant', relative: mei, pageToken };
      const proposed = await handlePageToolCall([FAMILY_PAGE], FAMILY_LINK_TOOL, ask, context);
      const data = proposed.structuredContent as LinkAnswer;
      assert.equal(data.question, 'Link Mei Chen as Ben Chen’s other dependant?');
      const saved = await handlePageToolCall([FAMILY_PAGE], FAMILY_LINK_TOOL, { ...ask, confirm: data.confirm }, context);
      assert.equal((saved.structuredContent as LinkAnswer).state, 'linked');
      const tree = await handlePageToolCall([FAMILY_PAGE], FAMILY_DATA_TOOL, { clientId: DEMO_IDS.ben, pageToken }, context);
      const read = tree.structuredContent as { linking: string; rows: Array<{ members: Array<{ name: string; relation: string }> }> };
      assert.equal(read.linking, 'demo');
      assert.ok(read.rows.flatMap((row) => row.members).some((member) => member.name === 'Mei Chen' && member.relation === 'Relative'));
    });
    await withDemoEnv(false, async () => {
      const crm = await startFakeCrm({ people: [], companies: [], extractedDocuments: [] });
      try {
        const context = contextFor(crm.url);
        const opened = await handlePageToolCall([FAMILY_PAGE], FAMILY_OPEN_TOOL, { client: 'Nobody' }, context);
        const answer = await handlePageToolCall([FAMILY_PAGE], FAMILY_LINK_TOOL, { clientId: DEMO_IDS.wei, relation: 'child', relative: 'Amy', pageToken: keyOf(opened) }, context);
        assert.equal(answer.content[0].text, LINK_NOT_CONNECTED);
      } finally {
        await crm.stop();
      }
    });
  } finally {
    fresh();
  }
});

// ---------- the page script ----------

const TREE = {
  clientId: 'demo-wei',
  title: 'Chen family',
  subline: '1 person',
  companies: [],
  rows: [{ heading: null, members: [{ name: 'Wei Chen', words: 'This client · age 47', relation: 'This client', isClient: true }] }],
  notes: [],
  linking: 'demo',
};

test('#1370 page: Link a person opens the form; Find shows the confirm; Cancel saves nothing; Link saves and reads the family again', async () => {
  let linked = false;
  const answer = (call: { name: string; arguments: Record<string, unknown> }) => {
    if (call.name === FAMILY_DATA_TOOL) {
      return answerData(linked ? { ...TREE, subline: '2 people', rows: [{ heading: 'Parents', members: [{ name: 'Mei Chen', words: 'Parent', relation: 'Parent', isClient: false }] }, ...TREE.rows] } : TREE);
    }
    if (call.arguments.relative === 'Chen') return answerData({ state: 'pick', message: '2 clients match that name. Nothing was changed.', choices: [{ id: 'id-mei', kind: 'person', name: 'Mei Chen', note: 'Person · Richmond' }, { id: 'id-lin', kind: 'person', name: 'Lin Chen', note: 'Person · Burnaby' }] });
    if (call.arguments.confirm === 'signed') {
      linked = true;
      return answerData({ state: 'linked', message: 'Linked Mei Chen as Wei Chen’s parent. Demo: only the demo changed, nothing in WealFlow.' });
    }
    return answerData({ state: 'confirm', message: 'x', question: 'Link Mei Chen as Wei Chen’s parent?', confirm: 'signed' });
  };
  const run = runPage(FAMILY_PAGE, answer, openerResult({ clientId: 'demo-wei' }));
  await run.settle();
  const open = run.button('+ Link a person');
  open.click();
  await run.settle();
  assert.equal(run.control('link-relation').focused, true, 'the form opens on the relation');
  assert.equal(run.button('+ Link a person').attrs.disabled, '', 'one form at a time');
  run.control('link-relation').type('parent');
  run.control('link-name').type('Chen');
  run.button('Find').click();
  await run.settle();
  // several match: the advisor chooses one; the choice is asked by its id
  assert.ok(run.page.textContent.includes('2 clients match that name.'));
  run.buttons().filter((node) => node.textContent === 'Choose')[0].click();
  await run.settle();
  assert.equal(JSON.stringify(run.calls.at(-1)?.arguments), JSON.stringify({ clientId: 'demo-wei', relation: 'parent', relative: 'id-mei', pageToken: 'key-from-opener' }));
  assert.ok(run.page.textContent.includes('Link Mei Chen as Wei Chen’s parent?'));
  assert.ok(run.page.textContent.includes('Nothing is saved until you press Link.'));
  assert.equal(run.button('Cancel').focused, true, 'focus on Cancel, so a second Enter never saves');
  // Cancel: no confirm sent
  run.button('Cancel').click();
  await run.settle();
  assert.ok(!run.calls.some((call) => call.arguments.confirm !== undefined), 'Cancel saves nothing');
  assert.ok(!run.page.textContent.includes('Link Mei Chen as'));
  // again, and Link
  run.button('+ Link a person').click();
  await run.settle();
  run.control('link-name').type('Mei Chen');
  run.button('Find').click();
  await run.settle();
  run.button('Link').click();
  await run.settle();
  const saved = run.calls.filter((call) => call.arguments.confirm !== undefined);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].arguments.confirm, 'signed');
  assert.ok(run.page.textContent.includes('Linked Mei Chen as Wei Chen’s parent.'));
  assert.ok(run.page.textContent.includes('Parents'), 'the family is read again and shows the link');
  assert.equal(run.calls.filter((call) => call.name === FAMILY_DATA_TOOL).length, 2);
});

test('#1370 page: nobody matches: the words and New client, which asks the chat and makes no one here', async () => {
  const answer = (call: { name: string; arguments: Record<string, unknown> }) => (call.name === FAMILY_DATA_TOOL
    ? answerData(TREE)
    : answerData({ state: 'refused', message: 'No client matches that name. Linking never makes a client: to add someone new, use New client first. Nothing was changed.', choices: [], newClient: true }));
  const run = runPage(FAMILY_PAGE, answer, openerResult({ clientId: 'demo-wei' }), { message: {} });
  await run.settle();
  run.button('+ Link a person').click();
  await run.settle();
  run.control('link-name').type('Zorblat Quisp');
  run.control('link-name').key('Enter');
  await run.settle();
  assert.ok(run.page.textContent.includes('No client matches that name.'));
  run.button('New client').click();
  await run.settle();
  assert.equal(JSON.stringify(run.messages('ui/message').at(-1)), JSON.stringify({ role: 'user', content: [{ type: 'text', text: 'Make a new WealFlow client named Zorblat Quisp.' }] }));
  assert.equal(run.calls.filter((call) => call.name === FAMILY_LINK_TOOL).length, 1, 'New client never links');
});

test('#1370 page: with the CRM the button stays coming soon and cannot be pressed', async () => {
  const run = runPage(FAMILY_PAGE, () => answerData({ ...TREE, linking: 'off' }), openerResult({ clientId: 'demo-wei' }));
  await run.settle();
  const button = run.button('+ Link a person');
  assert.equal(button.attrs.disabled, '');
  assert.equal(button.listeners.click, undefined);
  assert.ok(run.page.textContent.includes('Coming soon'));
});

// ---------- where the chat app shows pages, only the page's Link button saves ----------

test('#1370 pages shown: link_family_member is not listed and a call to it is refused; without pages it stays, and says to wait for the yes', async () => {
  const withFamily = [...TOOLS, ...pageToolDefinitions([FAMILY_PAGE])];
  assert.ok(!listedTools(withFamily, true, [FAMILY_PAGE]).some((tool) => tool.name === LINK_TOOL), 'not listed where the family page shows');
  assert.ok(listedTools(withFamily, false, [FAMILY_PAGE]).some((tool) => tool.name === LINK_TOOL), 'listed where no page shows');
  assert.ok(listedTools(TOOLS, true).some((tool) => tool.name === LINK_TOOL), 'listed when there is no family page to use');
  const description = TOOLS.find((tool) => tool.name === LINK_TOOL)?.description ?? '';
  assert.ok(description.includes('Then ask the advisor that question in the chat and wait for their answer.'), description);
  assert.ok(description.includes('never make the second call without their yes'), description);
  const server = startStdio({ WEALFLOW_MCP_DEMO: '1', WEALFLOW_API_URL: 'http://127.0.0.1:9' });
  try {
    const init = (await server.initialize()).result as { instructions: string };
    assert.ok(init.instructions.includes('open the family page with the client, person and relation: only its Link saves.'));
    const names = ((await server.request('tools/list')).result as { tools: Array<{ name: string }> }).tools.map((tool) => tool.name);
    assert.ok(names.includes(FAMILY_OPEN_TOOL) && !names.includes(LINK_TOOL), names.join(', '));
    const refused = await server.request('tools/call', { name: LINK_TOOL, arguments: { client: 'Wei Chen', person: 'Ben Chen', relation: 'son' } });
    assert.equal((refused.error as { code: number }).code, -32601);
    // the model opens the page asking; the page's own tool, with the page key and the opener's confirm, saves
    const opened = await server.call(FAMILY_OPEN_TOOL, { client: 'Lin Chen', person: 'Ben Chen', relation: 'son' });
    const asked = opened.structuredContent.link as LinkAnswer;
    assert.equal(asked.state, 'confirm');
    const ask = { clientId: opened.structuredContent.clientId, relation: asked.relation, relative: asked.relative?.id, pageToken: opened._meta['wealflow/pageToken'] };
    assert.equal((await server.call(FAMILY_LINK_TOOL, { ...ask, confirm: asked.confirm })).structuredContent.state, 'linked');
  } finally {
    server.stop();
  }
  const plain = startStdio({ WEALFLOW_MCP_DEMO: '1', WEALFLOW_API_URL: 'http://127.0.0.1:9' });
  try {
    await plain.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
    const names = ((await plain.request('tools/list')).result as { tools: Array<{ name: string }> }).tools.map((tool) => tool.name);
    assert.ok(names.includes(LINK_TOOL));
  } finally {
    plain.stop();
  }
});

test('#1370 the family opener with a person and relation: same rules, the confirm ready for the page, nothing saved', async () => {
  fresh();
  try {
    await withDemoEnv(true, async () => {
      const context = contextFor('http://127.0.0.1:9', true);
      const mei = makeMei();
      const open = async (args: Record<string, unknown>) => {
        const result = await handlePageToolCall([FAMILY_PAGE], FAMILY_OPEN_TOOL, args, context);
        return { result, text: result.content[0].text, link: (result.structuredContent as { link?: LinkAnswer }).link };
      };
      const asked = await open({ client: 'Wei Chen', person: 'Mei Chen', relation: 'mother' });
      assert.equal(asked.link?.state, 'confirm');
      assert.equal(asked.link?.question, 'Link Mei Chen as Wei Chen’s parent?');
      assert.equal(asked.link?.relative?.id, mei);
      assert.ok(asked.text.endsWith('The family page is open in the chat. Link Mei Chen as Wei Chen’s parent? Nothing is saved until the advisor says yes. Only the page\'s Link button saves.'), asked.text);
      assert.ok(!/[0-9a-f]{8}-[0-9a-f]{4}/.test(asked.text), 'no id in what the model is told');
      await open({ client: 'Wei Chen', person: 'Mei Chen', relation: 'mother', confirm: asked.link?.confirm });
      assert.deepEqual(demoLinkedTies(), [], 'opening never saves, even handed the confirm');
      // each rule, as the Link form says it, and no confirm to save with
      const cases: Array<[Record<string, unknown>, string]> = [
        [{ client: 'Wei Chen', person: 'Wei Chen', relation: 'child' }, LINK_SELF],
        ...[{ client: 'Wei Chen', person: 'Chen Holdings Ltd' }, { client: 'Chen Holdings Ltd', person: 'Ben Chen' }, { clientId: DEMO_IDS.holdings, person: 'Ben Chen' }]
          .map((args): [Record<string, unknown>, string] => [{ ...args, relation: 'child' }, 'Chen Holdings Ltd is a company. Only a person is linked as family. Nothing was changed.']),
        [{ client: 'Wei Chen', person: 'Amy Chen', relation: 'daughter' }, 'Amy Chen is already linked to Wei Chen as Wei’s child. Nothing was changed.'],
        [{ client: 'Wei Chen', person: 'Mei Chen', relation: 'wife' }, 'Wei Chen already has a spouse or partner linked (Lin Chen). A person has one spouse or partner. Nothing was changed.'],
        ...[...sinForms(), `${sinForms()[0]}RT0001`].map((typed): [Record<string, unknown>, string] => [{ client: 'Wei Chen', person: typed, relation: 'child' }, LINK_SIN_REFUSED]),
      ];
      for (const [args, message] of cases) {
        const answer = await open(args);
        assert.equal(answer.link?.message, message);
        assert.equal(answer.link?.confirm, undefined);
      }
      assert.equal((await open({ client: 'Chen', clientId: DEMO_IDS.lin, person: 'Mei Chen', relation: 'mother' })).link?.question, 'Link Mei Chen as Lin Chen’s parent?', 'the id settles the client');
      const nobody = await open({ client: 'Wei Chen', person: 'Zorblat Quisp', relation: 'child' });
      assert.equal(nobody.link?.newClient, true);
      assert.deepEqual(createdClients('person').map((record) => record.id), [mei], 'never makes a client');
      // opened without a person: no link asked
      assert.equal((await open({ client: 'Wei Chen' })).link, undefined);
      // the page's Link tool with the page key and the opener's confirm saves exactly that link
      const saved = await handlePageToolCall([FAMILY_PAGE], FAMILY_LINK_TOOL, { clientId: DEMO_IDS.wei, relation: asked.link?.relation, relative: mei, confirm: asked.link?.confirm, pageToken: keyOf(asked.result) }, context);
      assert.equal((saved.structuredContent as LinkAnswer).state, 'linked');
      assert.deepEqual(demoLinkedTies().map(({ kind, personId, relativeId }) => [kind, personId, relativeId]), [['PARENT', DEMO_IDS.wei, mei]]);
    });
  } finally {
    fresh();
  }
});

test('#1370 page opened to link: the confirm shows with Cancel focused; Cancel saves nothing; Link saves', async () => {
  const proposal = { state: 'confirm', message: 'x', question: 'Link Mei Chen as Wei Chen’s parent?', confirm: 'signed', relation: 'parent', relative: { id: 'id-mei', kind: 'person', name: 'Mei Chen', note: 'Person' } };
  const answer = (call: { name: string; arguments: Record<string, unknown> }) => (call.name === FAMILY_DATA_TOOL
    ? answerData(TREE)
    : answerData({ state: 'linked', message: 'Linked Mei Chen as Wei Chen’s parent. Demo: only the demo changed, nothing in WealFlow.' }));
  const cancelled = runPage(FAMILY_PAGE, answer, openerResult({ clientId: 'demo-wei', link: proposal }));
  await cancelled.settle();
  assert.ok(cancelled.page.textContent.includes('Link Mei Chen as Wei Chen’s parent?'));
  assert.equal(cancelled.button('Cancel').focused, true, 'focus on Cancel');
  assert.equal(cancelled.calls.filter((call) => call.name === FAMILY_LINK_TOOL).length, 0, 'opening asks nothing');
  cancelled.button('Link').key('Escape');
  await cancelled.settle();
  assert.equal(cancelled.calls.filter((call) => call.name === FAMILY_LINK_TOOL).length, 0, 'Escape closes, saves nothing');
  assert.ok(!cancelled.page.textContent.includes('Link Mei Chen as'));
  const pressed = runPage(FAMILY_PAGE, answer, openerResult({ clientId: 'demo-wei', link: proposal }));
  await pressed.settle();
  pressed.button('Link').click();
  await pressed.settle();
  assert.equal(JSON.stringify(pressed.calls.find((call) => call.name === FAMILY_LINK_TOOL)?.arguments), JSON.stringify({ clientId: 'demo-wei', relation: 'parent', relative: 'id-mei', confirm: 'signed', pageToken: 'key-from-opener' }));
  assert.ok(pressed.page.textContent.includes('Linked Mei Chen as Wei Chen’s parent.'));
  // Link pressed after the confirm's 5 minutes: asked again, the page says why (announced, above the question)
  const late = runPage(FAMILY_PAGE, (call) => answerData(call.name === FAMILY_DATA_TOOL ? TREE : { ...proposal, confirm: 'new', stale: LINK_CONFIRM_EXPIRED, expired: true }), openerResult({ clientId: 'demo-wei', link: proposal }));
  await late.settle();
  late.button('Link').click();
  await late.settle();
  assert.ok(late.page.all().some((node) => node.attrs.role === 'status' && node.textContent === LINK_LATE));
  assert.ok(late.page.textContent.indexOf(LINK_LATE) < late.page.textContent.indexOf(proposal.question));
  assert.equal(late.button('Cancel').focused, true);
  // with the CRM the page never shows a confirm
  const real = runPage(FAMILY_PAGE, () => answerData({ ...TREE, linking: 'off' }), openerResult({ clientId: 'demo-wei', link: { state: 'refused', message: LINK_NOT_CONNECTED } }));
  await real.settle();
  assert.ok(real.page.textContent.includes(LINK_NOT_CONNECTED));
  assert.equal(real.buttons().filter((node) => node.textContent === 'Link' || node.textContent === 'Cancel').length, 0);
});

test('#1370 several or none match: the relation asked is kept, so a client chosen next is linked as asked', async () => {
  fresh();
  try {
    await withDemoEnv(true, async () => {
      const context = contextFor('http://127.0.0.1:9', true);
      const mei = makeMei();
      const opened = await handlePageToolCall([FAMILY_PAGE], FAMILY_OPEN_TOOL, { client: 'Ben Chen', person: 'Chen', relation: 'daughter' }, context);
      const pick = (opened.structuredContent as { link: LinkAnswer }).link;
      assert.equal(pick.state, 'pick');
      assert.equal(pick.relation, 'child');
      assert.equal((await link({ client: 'Ben Chen', relative: 'Zorblat Quisp', relation: 'daughter' })).relation, 'child');
      const chosen = await handlePageToolCall([FAMILY_PAGE], FAMILY_LINK_TOOL, { clientId: DEMO_IDS.ben, relation: pick.relation, relative: mei, pageToken: keyOf(opened) }, context);
      assert.equal((chosen.structuredContent as LinkAnswer).question, 'Link Mei Chen as Ben Chen’s child?');
    });
  } finally {
    fresh();
  }
  const answer = (call: { name: string; arguments: Record<string, unknown> }) => (call.name === FAMILY_DATA_TOOL ? answerData(TREE) : answerData({ state: 'confirm', message: 'x', question: 'q?', confirm: 'signed' }));
  const choices = [{ id: 'id-mei', kind: 'person', name: 'Mei Chen', note: 'Person' }, { id: 'id-lin', kind: 'person', name: 'Lin Chen', note: 'Person' }];
  const run = runPage(FAMILY_PAGE, answer, openerResult({ clientId: 'demo-wei', link: { state: 'pick', message: '2 clients match that name. Nothing was changed.', relation: 'child', choices } }));
  await run.settle();
  assert.equal(run.control('link-relation').value, 'child');
  run.buttons().filter((node) => node.textContent === 'Choose')[0].click();
  await run.settle();
  assert.equal(run.calls.find((call) => call.name === FAMILY_LINK_TOOL)?.arguments.relation, 'child', 'never spouse by default');
  // a relation word not understood: Choose…, no default, and Find waits for a relation
  const unsure = runPage(FAMILY_PAGE, answer, openerResult({ clientId: 'demo-wei', link: { state: 'refused', message: LINK_UNKNOWN_RELATION } }));
  await unsure.settle();
  assert.equal(unsure.control('link-relation').value, '');
  assert.equal(unsure.control('link-relation').children[0].textContent, 'Choose…');
  unsure.control('link-name').type('Mei Chen');
  unsure.button('Find').click();
  await unsure.settle();
  assert.ok(unsure.page.textContent.includes('Choose how they are related.') && !unsure.calls.some((call) => call.name === FAMILY_LINK_TOOL));
  unsure.control('link-relation').type('parent');
  unsure.button('Find').click();
  await unsure.settle();
  assert.equal(unsure.calls.find((call) => call.name === FAMILY_LINK_TOOL)?.arguments.relation, 'parent');
});

test('#1370 follow-ups: a name and an id for one family: the id decides, a company id is refused, a person id is linked to', async () => {
  fresh();
  try {
    await withDemoEnv(true, async () => {
      const context = contextFor('http://127.0.0.1:9', true);
      const mei = makeMei();
      const open = async (args: Record<string, unknown>) => ((await handlePageToolCall([FAMILY_PAGE], FAMILY_OPEN_TOOL, args, context)).structuredContent as { link?: LinkAnswer }).link;
      const company = await open({ client: 'Wei Chen', clientId: DEMO_IDS.holdings, person: 'Mei Chen', relation: 'mother' });
      assert.equal(company?.message, 'Chen Holdings Ltd is a company. Only a person is linked as family. Nothing was changed.');
      assert.equal(company?.confirm, undefined);
      const person = await open({ client: 'Chen Holdings Ltd', clientId: DEMO_IDS.wei, person: 'Mei Chen', relation: 'mother' });
      assert.equal(person?.question, 'Link Mei Chen as Wei Chen’s parent?');
      assert.equal(person?.relative?.id, mei);
    });
  } finally {
    fresh();
  }
});

test('#1370 follow-ups: the typed name stays in the form; a confirm for another client says so; same names show their place', async () => {
  fresh();
  try {
    await withDemoEnv(true, async () => {
      const context = contextFor('http://127.0.0.1:9', true);
      const opened = async (person: string) => (await handlePageToolCall([FAMILY_PAGE], FAMILY_OPEN_TOOL, { client: 'Wei Chen', person, relation: 'cousin' }, context)).structuredContent as { link: LinkAnswer; person?: string };
      const cousin = await opened('Mei Chen');
      assert.deepEqual([cousin.link.message, cousin.person], [LINK_UNKNOWN_RELATION, 'Mei Chen']);
      for (const typed of [...sinForms(), DEMO_IDS.lin]) assert.equal((await opened(typed)).person, undefined, 'never a SIN or an id');
      // two clients named Mei Chen: the confirm says where each is, as the pick list does
      const richmond = makeMei();
      assert.equal((await link({ client: 'Wei Chen', relative: richmond, relation: 'mother' })).places, undefined, 'one client with the name: names only');
      const burnaby = nextDemoClientId();
      recordDemoClient({ kind: 'person', record: { id: burnaby, name: { firstName: 'Mei', lastName: 'Chen' }, city: 'Burnaby' }, made: { by: 'test', at: '2026-12-09T10:00:00Z' } });
      const asked = await link({ client: 'Wei Chen', relative: richmond, relation: 'mother' });
      assert.equal(asked.places, 'Mei Chen: Person · Richmond.');
      assert.equal(asked.message, 'Link Mei Chen as Wei Chen’s parent? Mei Chen: Person · Richmond. Nothing is saved until the advisor says yes.');
    });
  } finally {
    fresh();
  }
  const answer = (said: Record<string, unknown>) => (call: { name: string }) => answerData(call.name === FAMILY_DATA_TOOL ? TREE : said);
  const cousin = runPage(FAMILY_PAGE, answer({}), openerResult({ clientId: 'demo-wei', link: { state: 'refused', message: LINK_UNKNOWN_RELATION }, person: 'Mei Chen' }));
  await cousin.settle();
  assert.equal(cousin.control('link-name').value, 'Mei Chen');
  // Link pressed and the name now finds another client: the server's sentence, not the 5 minutes
  const proposal = { state: 'confirm', message: 'x', question: 'Link Mei Chen as Wei Chen’s parent?', confirm: 'signed', relation: 'parent', relative: { id: 'id-mei', kind: 'person', name: 'Mei Chen', note: 'Person · Richmond' }, places: 'Mei Chen: Person · Richmond.' };
  const other = runPage(FAMILY_PAGE, answer({ ...proposal, confirm: 'new', stale: LINK_CONFIRM_OTHER, expired: false }), openerResult({ clientId: 'demo-wei', link: proposal }));
  await other.settle();
  assert.ok(other.page.textContent.includes('Mei Chen: Person · Richmond.'), 'the place shows on the confirm');
  other.button('Link').click();
  await other.settle();
  assert.ok(other.page.all().some((node) => node.attrs.role === 'status' && node.textContent === LINK_CONFIRM_OTHER));
  assert.ok(!other.page.textContent.includes(LINK_LATE));
  // several match: the plain status style, not the warning one
  const pick = runPage(FAMILY_PAGE, answer({}), openerResult({ clientId: 'demo-wei', link: { state: 'pick', message: '2 clients match that name. Nothing was changed.', relation: 'child', choices: [] } }));
  await pick.settle();
  const said = pick.page.all().find((node) => node.attrs.id === 'link-said');
  assert.deepEqual(said?.className.split(' '), ['said', 'm']);
  const none = runPage(FAMILY_PAGE, answer({}), openerResult({ clientId: 'demo-wei', link: { state: 'refused', message: LINK_UNKNOWN_RELATION } }));
  await none.settle();
  assert.ok(none.page.all().find((node) => node.attrs.id === 'link-said')?.className.split(' ').includes('bad'));
});
