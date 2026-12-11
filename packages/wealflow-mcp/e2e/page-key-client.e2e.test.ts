// #1372: every saving page's key works only for the client (Match: the document) the page was opened for. A key handed to
// one client's page, sent back with another client, is refused in plain words that say nothing about the other client.
// On the made-up demo family (Chen) only. Ways this could fail:
// - Check values: a key for Lin loads or saves Wei's lines, or a Lin key sends Wei's value id with Lin's name
// - Check values: a key from an opener that found no one client acts as the page for every client
// - Edit: the load answers another client's details (the save was tied in #1366)
// - Match: a key for one document loads or files another; a page for the list cannot file its documents any more
// - the page forgets to send its client with a save, so its own saves are refused
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handlePageToolCall, type PageToolResult } from '../src/pages.ts';
import { resetDemoCreated, demoFilingOf } from '../src/demo/created.ts';
import { resetDemoEdits } from '../src/demo/edits.ts';
import { demoDecisionFor, resetDemoDecisions } from '../src/ui/demo/check.ts';
import { DEMO_CLIENT_DOCUMENTS, DEMO_IDS, DEMO_NO_CLIENT_NOA } from '../src/ui/demo/client.ts';
import { loadCheckList, NO_SUCH_LINE, type CheckList } from '../src/pages-data/check.ts';
import { CHECK_LOAD_TOOL, CHECK_OPEN_TOOL, CHECK_OTHER_CLIENT, CHECK_PAGE, CHECK_SAVE_TOOL } from '../src/ui/pages/check.ts';
import { EDIT_LOAD_TOOL, EDIT_OPEN_TOOL, EDIT_OTHER_CLIENT, EDIT_PAGE } from '../src/ui/pages/edit.ts';
import { MATCH_FILE_TOOL, MATCH_LOAD_TOOL, MATCH_OPEN_TOOL, MATCH_OTHER_DOCUMENT, MATCH_PAGE } from '../src/ui/pages/match.ts';
import type { WealFlowConfig } from '../src/config.ts';
import { answerData, contextFor, DEMO, keyOf, openerResult, runPage, withDemoEnv, type ToolCall } from './page-harness.ts';

const demoConfig = { demo: true } as unknown as WealFlowConfig;
const context = () => contextFor('http://127.0.0.1:9', true);
const fresh = (): void => {
  resetDemoCreated();
  resetDemoEdits();
  resetDemoDecisions();
};

// A value id on one of the client's open lines that the chat may decide.
const openFact = async (id: string): Promise<string> => {
  const list = await loadCheckList(demoConfig, { kind: 'person', id }, undefined, DEMO);
  const row = list.rows.find((candidate) => !candidate.hidden && !candidate.empty && candidate.years.some((year) => year.open));
  const year = row?.years.find((candidate) => candidate.open);
  assert.ok(year !== undefined, `the demo has an open line for ${id}`);
  return year.factId;
};

// The refusal: an error with only the fixed words, and nothing of the other client in it (name, id, value, document).
const assertRefused = (result: PageToolResult, words: string, other: { name: string; ids: readonly string[] }): void => {
  assert.equal(result.isError, true);
  assert.deepEqual(result.content, [{ type: 'text', text: words }]);
  assert.deepEqual(result.structuredContent, { message: words });
  const all = JSON.stringify(result);
  for (const leak of [other.name, ...other.ids, '$']) assert.ok(!all.includes(leak), `the refusal names nothing of the other client (${leak.slice(0, 4)})`);
};

const call = (page: typeof CHECK_PAGE, name: string, args: Record<string, unknown>) => handlePageToolCall([page], name, args, context());

test('#1372 Check values: a key opened for Lin cannot read or save Wei\'s lines, by her name or his value id', async () => {
  fresh();
  try {
    await withDemoEnv(true, async () => {
      const lin = await openFact(DEMO_IDS.lin);
      const wei = await openFact(DEMO_IDS.wei);
      const pageToken = keyOf(await call(CHECK_PAGE, CHECK_OPEN_TOOL, { client: 'Lin Chen' }));
      const LIN = { clientKind: 'person', clientId: DEMO_IDS.lin };
      const WEI = { clientKind: 'person', clientId: DEMO_IDS.wei };
      const approve = (factId: string) => JSON.stringify([{ factId, action: 'approve' }]);
      const other = { name: 'Wei', ids: [DEMO_IDS.wei, wei] };

      // the attack: Lin's key presented with Wei, on the load and on the save
      assertRefused(await call(CHECK_PAGE, CHECK_LOAD_TOOL, { ...WEI, pageToken }), CHECK_OTHER_CLIENT, other);
      assertRefused(await call(CHECK_PAGE, CHECK_SAVE_TOOL, { ...WEI, decisions: approve(wei), pageToken }), CHECK_OTHER_CLIENT, other);
      // Lin's key without a client is not the page for every client
      assertRefused(await call(CHECK_PAGE, CHECK_SAVE_TOOL, { decisions: approve(wei), pageToken }), CHECK_OTHER_CLIENT, other);
      // Lin's name with Wei's value id: his value is on none of her lines
      const smuggled = await call(CHECK_PAGE, CHECK_SAVE_TOOL, { ...LIN, decisions: approve(wei), pageToken });
      assert.deepEqual(smuggled.structuredContent, { saved: false, message: NO_SUCH_LINE, decided: [] });
      assert.equal(demoDecisionFor(wei), undefined, 'nothing saved on Wei');

      // her own page still reads and saves her own lines
      const loaded = await call(CHECK_PAGE, CHECK_LOAD_TOOL, { ...LIN, pageToken });
      assert.equal((loaded.structuredContent as CheckList).client, 'Lin Chen');
      const own = await call(CHECK_PAGE, CHECK_SAVE_TOOL, { ...LIN, decisions: approve(lin), pageToken });
      assert.equal((own.structuredContent as { saved?: boolean }).saved, true, String(own.content[0].text));
      assert.equal(demoDecisionFor(lin)?.status, 'APPROVED');
    });
  } finally {
    fresh();
  }
});

test('#1372 Check values: the page for every client saves any client; a key from an opener that found no one is for none', async () => {
  fresh();
  try {
    await withDemoEnv(true, async () => {
      const wei = await openFact(DEMO_IDS.wei);
      const approve = JSON.stringify([{ factId: wei, action: 'approve' }]);
      const every = keyOf(await call(CHECK_PAGE, CHECK_OPEN_TOOL, {}));
      // the page for every client is not a page for one client
      assertRefused(await call(CHECK_PAGE, CHECK_LOAD_TOOL, { clientKind: 'person', clientId: DEMO_IDS.wei, pageToken: every }), CHECK_OTHER_CLIENT, { name: 'Wei', ids: [DEMO_IDS.wei] });
      for (const asked of ['Nobody', 'Chen']) {
        const none = keyOf(await call(CHECK_PAGE, CHECK_OPEN_TOOL, { client: asked }));
        assertRefused(await call(CHECK_PAGE, CHECK_SAVE_TOOL, { decisions: approve, pageToken: none }), CHECK_OTHER_CLIENT, { name: 'Wei', ids: [wei] });
        assertRefused(await call(CHECK_PAGE, CHECK_LOAD_TOOL, { pageToken: none }), CHECK_OTHER_CLIENT, { name: 'Wei', ids: [wei] });
      }
      assert.equal(demoDecisionFor(wei), undefined);
      const saved = await call(CHECK_PAGE, CHECK_SAVE_TOOL, { decisions: approve, pageToken: every });
      assert.equal((saved.structuredContent as { saved?: boolean }).saved, true, String(saved.content[0].text));
    });
  } finally {
    fresh();
  }
});

test('#1372 Edit: a key opened for Ben cannot load Wei\'s details', async () => {
  fresh();
  try {
    await withDemoEnv(true, async () => {
      const pageToken = keyOf(await call(EDIT_PAGE, EDIT_OPEN_TOOL, { client: 'Ben Chen' }));
      assertRefused(await call(EDIT_PAGE, EDIT_LOAD_TOOL, { clientKind: 'person', clientId: DEMO_IDS.wei, pageToken }), EDIT_OTHER_CLIENT, { name: 'Wei', ids: [DEMO_IDS.wei] });
      assertRefused(await call(EDIT_PAGE, EDIT_LOAD_TOOL, { clientKind: 'company', clientId: DEMO_IDS.holdings, pageToken }), EDIT_OTHER_CLIENT, { name: 'Holdings', ids: [DEMO_IDS.holdings] });
      const own = await call(EDIT_PAGE, EDIT_LOAD_TOOL, { clientKind: 'person', clientId: DEMO_IDS.ben, pageToken });
      assert.equal(own.content[0].text, 'Edit page for Ben Chen.');
    });
  } finally {
    fresh();
  }
});

test('#1372 Match: a key for one document cannot load or file another; the list page still files its documents', async () => {
  fresh();
  try {
    await withDemoEnv(true, async () => {
      const noa = String(DEMO_NO_CLIENT_NOA.id);
      const found = DEMO_CLIENT_DOCUMENTS.find((document) => document.owner === DEMO_IDS.lin && document.status === 'READY');
      assert.ok(found !== undefined);
      const linT1 = String(found.id);
      const pageToken = keyOf(await call(MATCH_PAGE, MATCH_OPEN_TOOL, { document: noa }));
      const lin = { name: 'Lin', ids: [DEMO_IDS.lin, linT1] };
      // the attack: the notice's key presented with Lin's return (filed on her): no "Filed on Lin Chen" comes back
      assertRefused(await call(MATCH_PAGE, MATCH_LOAD_TOOL, { document: linT1, pageToken }), MATCH_OTHER_DOCUMENT, lin);
      assertRefused(await call(MATCH_PAGE, MATCH_LOAD_TOOL, { document: '', pageToken }), MATCH_OTHER_DOCUMENT, lin);
      assertRefused(await call(MATCH_PAGE, MATCH_FILE_TOOL, { documentId: linT1, clientKind: 'person', clientId: DEMO_IDS.lin, pageToken }), MATCH_OTHER_DOCUMENT, lin);
      // a load naming the notice with a file id for Lin's return still loads only by its own field
      assertRefused(await call(MATCH_PAGE, MATCH_LOAD_TOOL, { document: linT1, documentId: noa, pageToken }), MATCH_OTHER_DOCUMENT, lin);
      // a key from an opener that found no document is for none
      const none = keyOf(await call(MATCH_PAGE, MATCH_OPEN_TOOL, { document: DEMO_IDS.wei.replace(/.$/, 'e') }));
      assertRefused(await call(MATCH_PAGE, MATCH_LOAD_TOOL, { document: '', pageToken: none }), MATCH_OTHER_DOCUMENT, lin);
      assert.equal(demoFilingOf(linT1), undefined);

      // the page for the list loads and files any document on it; the notice's own page files the notice
      const list = keyOf(await call(MATCH_PAGE, MATCH_OPEN_TOOL, {}));
      assert.equal((await call(MATCH_PAGE, MATCH_LOAD_TOOL, { document: noa, pageToken: list })).isError, undefined);
      const filed = await call(MATCH_PAGE, MATCH_FILE_TOOL, { documentId: noa, clientKind: 'person', clientId: DEMO_IDS.wei, pageToken: list });
      assert.equal((filed.structuredContent as { filed?: boolean }).filed, true, String(filed.content[0].text));
      fresh();
      const own = await call(MATCH_PAGE, MATCH_FILE_TOOL, { documentId: noa, clientKind: 'person', clientId: DEMO_IDS.wei, pageToken });
      assert.equal((own.structuredContent as { filed?: boolean }).filed, true, String(own.content[0].text));
    });
  } finally {
    fresh();
  }
});

test('#1372 the Check values page sends its client with every save (and none on the page for every client)', async () => {
  const FACT = DEMO_IDS.wei.replace(/.$/, 'f');
  const row = () => ({ id: FACT, client: 'Wei Chen', document: 'T1 2025', code: '15000', name: 'Total income', years: [{ factId: FACT, year: null, value: '$1', open: true, empty: false, amount: true }], held: false, hidden: false, empty: false, money: true });
  const answer = (call: ToolCall) => (call.name === CHECK_LOAD_TOOL
    ? answerData({ rows: [row()], total: 1, notes: [], saving: 'demo' })
    : answerData({ saved: true, message: 'Approved 1 value.', decided: [{ factId: FACT, how: 'approved', value: '$1' }] }));
  for (const [opened, scope] of [
    [{ clientKind: 'person', clientId: DEMO_IDS.wei }, { clientKind: 'person', clientId: DEMO_IDS.wei }],
    [{}, {}],
  ] as const) {
    const { calls, settle, button } = runPage(CHECK_PAGE, answer, openerResult(opened));
    await settle();
    await settle();
    button('Approve').listeners.click();
    await settle();
    const save = calls.find((one) => one.name === CHECK_SAVE_TOOL);
    assert.ok(save !== undefined, 'a save was sent');
    const { decisions: _decisions, pageToken: _key, ...sent } = save.arguments;
    assert.deepEqual(sent, scope);
    assert.deepEqual(calls.filter((one) => one.name === CHECK_LOAD_TOOL).map((one) => one.arguments.clientId), [scope.clientId]);
  }
});
