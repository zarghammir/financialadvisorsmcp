// The Match page (#1297). Ways this could fail:
// - a document is filed on a client from a name alone, or when two clients share the signed ID, or when the name on
//   the document differs from the one on file (the automatic attach's own bar: one same ID, same name)
// - the page's word is taken for the client: a made-up client id or document id files something
// - a filed demo document still shows on no client in Today, the lists or the client page; or the opposite
// - with the CRM, filing pretends to work or calls the CRM: until #1293 it must change nothing and say so
// - the model or the page is told what a document says about who it is for (fingerprint, date of birth)
// - a page-only tool answers the model (no page key)
// - the page offers File where the chat may not file, or no way on to WealFlow where it can't
// - anything reaches stderr in a normal open, load and file

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { enabledPages, handlePageToolCall, isAppOnly, modelVisibleTools, pageToolDefinitions, PAGE_MIME_TYPE } from '../src/pages.ts';
import { demoFilingOf, resetDemoCreated } from '../src/demo/created.ts';
import { resetDemoEdits } from '../src/demo/edits.ts';
import { handleToolCall } from '../src/tools.ts';
import { MATCH_FILE_TOOL, MATCH_LOAD_TOOL, MATCH_OPEN_TOOL, MATCH_OTHER_DOCUMENT, MATCH_PAGE, MATCH_PAGE_URI } from '../src/ui/pages/match.ts';
import { TODAY_ASKS, TODAY_OPEN_TOOL, TODAY_PAGE } from '../src/ui/pages/today.ts';
import { PAGES } from '../src/ui/pages/index.ts';
import {
  autoFamily,
  fileDocument,
  fileText,
  loadMatch,
  MATCH_NOT_CONNECTED,
  MATCH_ON_WEBSITE,
  MATCH_SAVING_OFF_NOTE,
  matchOpenText,
  NAME_ONLY_NOT_FILED,
  NOT_SURE_NOT_FILED,
  websiteLink,
  type DocumentIdentity,
  type FileAnswer,
  type MatchSource,
  type MatchView,
} from '../src/pages-data/match.ts';
import { DEMO_MATCH_SOURCE } from '../src/ui/demo/match.ts';
import { DEMO_CLIENT_SOURCE, DEMO_IDS, DEMO_NO_CLIENT_NOA } from '../src/ui/demo/client.ts';
import { demoToday } from '../src/ui/demo/today.ts';
import { demoFirmDocuments } from '../src/ui/demo/lists.ts';
import { openClient } from '../src/pages-data/client.ts';
import type { SinFingerprint } from '../../twenty-apps/wealflow-documents/src/sin-fingerprint/sin-fingerprint.ts';
import {
  answerData,
  contextFor,
  DEMO,
  fakeId,
  keyOf,
  NO_DEMO,
  openerResult,
  ownScript,
  runPage,
  startFakeCrm,
  startStdio,
  withDemoEnv,
  type Answer,
  type FakeData,
} from './page-harness.ts';

const NOA = String(DEMO_NO_CLIENT_NOA.id);
const demoConfig = contextFor('http://127.0.0.1:9', true).config;
const fresh = (): void => {
  resetDemoCreated();
  resetDemoEdits();
};
const LINK = `http://127.0.0.1:9/object/extractedDocument/${NOA}`;

// What a test document says about who it is for, and the people and companies on file, made up here.
const print = (word: string): SinFingerprint => ({ keyId: 'demofake', hash: word.repeat(64 / word.length) });
const weiOnNotice = (change: Partial<{ firstName: string; lastName: string; dateOfBirth: string; sinFingerprint: SinFingerprint }> = {}): DocumentIdentity => ({
  kind: 'person',
  person: { firstName: 'Wei', lastName: 'Chen', dateOfBirth: '1979-03-14', sinFingerprint: print('fake'), ...change },
});
const person = (id: string, firstName: string, lastName: string, sinFingerprint?: SinFingerprint, dateOfBirth: string | null = null) => ({
  id, firstName, lastName, ...(sinFingerprint === undefined ? {} : { sinFingerprint }), dateOfBirth, primaryEmail: null,
});
// A nine-digit business number root, built here so no file holds a long digit run.
const businessNumber = (first: string): string => `${first}${['1', '2', '3', '4', '5', '6', '7', '8'].join('')}RC0001`;
const T2_DOCUMENT = fakeId('d0c0e201');
const T2_RECORD = { id: T2_DOCUMENT, documentFamily: 'T2', year: 2025, status: 'READY', pagesReadAt: '2026-12-08T10:00:00Z', personId: null, companyId: null };

const sourceWith = (change: Partial<MatchSource>): MatchSource => ({ ...DEMO_MATCH_SOURCE, ...change });
const personSource = (identity: DocumentIdentity | undefined, people: ReturnType<typeof person>[]): MatchSource => sourceWith({
  identity: (id) => (id === NOA ? identity : undefined),
  people: async () => ({ records: people, complete: true }),
});
const companySource = (t2: { name?: string; businessNumber?: string }, companies: Array<{ id: string; name: string | null; businessNumber: string | null }>): MatchSource => sourceWith({
  documents: async () => [...demoFirmDocuments(), T2_RECORD],
  identity: (id) => (id === T2_DOCUMENT ? { kind: 'company', company: t2 } : undefined),
  companies: async () => ({ records: companies, complete: true }),
});
const documentView = (view: MatchView) => {
  assert.equal(view.view, 'document', JSON.stringify(view));
  return view as Extract<MatchView, { view: 'document' }>;
};

// ---------- tools ----------

test('the Match page is on with WEALFLOW_MCP_PAGES=1 or demo mode; the model sees only suggest_match; load and file are page only; Today\'s button asks for it', () => {
  assert.ok(!enabledPages({}).includes(MATCH_PAGE));
  assert.ok(enabledPages({ WEALFLOW_MCP_PAGES: '1' }).includes(MATCH_PAGE));
  assert.ok(enabledPages(DEMO).includes(MATCH_PAGE));
  assert.ok(PAGES.includes(MATCH_PAGE));
  const tools = pageToolDefinitions([MATCH_PAGE]);
  assert.deepEqual(modelVisibleTools(tools).map((tool) => tool.name), [MATCH_OPEN_TOOL]);
  assert.equal(MATCH_OPEN_TOOL, 'suggest_match');
  for (const name of [MATCH_LOAD_TOOL, MATCH_FILE_TOOL]) assert.ok(isAppOnly(tools.find((tool) => tool.name === name) ?? (null as never)), `${name} is page only`);
  const opener = tools.find((tool) => tool.name === MATCH_OPEN_TOOL);
  assert.equal(opener?._meta.ui.resourceUri, MATCH_PAGE_URI);
  // Today's "Match it" asks the chat for "Open WealFlow Match for the documents with no client."; the opener's
  // description is what the model picks it by, and an empty ask lists the documents with no client
  assert.match(TODAY_ASKS.match, /^Open WealFlow Match for the documents with no client\.$/);
  assert.match(String(opener?.description), /^Open WealFlow Match: .*list the documents with no client when none is named/);
  assert.ok(ownScript(TODAY_PAGE).includes(TODAY_ASKS.match) || TODAY_PAGE.html().includes(TODAY_ASKS.match), 'Today\'s page carries the ask');
});

test('demo: the notice on no client is a strict ID match for Wei Chen; File puts it on Wei Chen, and Today, the lists and the client page show it there', async () => {
  fresh();
  try {
    await withDemoEnv(true, async () => {
      const list = await loadMatch(demoConfig, {}, DEMO);
      assert.equal(list.view, 'list');
      assert.deepEqual(list.view === 'list' ? [list.documents.map((document) => [document.id, document.label, document.read]), list.filing] : [], [[[NOA, 'NOA 2024', 'Dec 7, 2026']], 'demo']);
      const view = documentView(await loadMatch(demoConfig, { document: 'NOA 2024' }, DEMO));
      assert.equal(view.document.id, NOA);
      assert.deepEqual([view.suggestion?.client.name, view.suggestion?.client.id, view.suggestion?.strict, view.others], ['Wei Chen', DEMO_IDS.wei, true, 0]);
      assert.equal(view.message, 'WealFlow suggests Wei Chen. The SIN on the document matches the one on file, and so does the name.');
      assert.equal(view.filedOn, undefined);
      // the words "the notice" point at it too
      assert.equal(documentView(await loadMatch(demoConfig, { document: 'the notice' }, DEMO)).document.id, NOA);

      assert.equal((await demoToday()).documentsUnmatched, 1);
      const context = contextFor('http://127.0.0.1:9', true);
      const weiCount = async (): Promise<number> => {
        const page = await openClient(DEMO_CLIENT_SOURCE, 'Wei Chen');
        return page.view === 'client' ? page.client.documents.length : -1;
      };
      const onNoClient = async (): Promise<number> => {
        const firm = JSON.parse(String((await handleToolCall('list_documents', { show: 'read' }, context)).content[0].text)) as { documents: Array<{ client: string | null }> };
        return firm.documents.filter((document) => document.client === null).length;
      };
      const weiBefore = await weiCount();
      assert.equal(await onNoClient(), 1);
      const filed = await fileDocument(demoConfig, NOA, { kind: 'person', id: DEMO_IDS.wei }, DEMO);
      assert.deepEqual([filed.filed, filed.message, filed.client?.name], [true, 'Filed on Wei Chen via chat. Demo: only the demo changed, nothing in WealFlow.', 'Wei Chen']);
      assert.equal(fileText(filed), 'Filed on Wei Chen.');
      assert.equal(demoFilingOf(NOA)?.clientId, DEMO_IDS.wei);

      const after = documentView(await loadMatch(demoConfig, { document: NOA }, DEMO));
      assert.deepEqual([after.filedOn?.name, after.message, after.suggestion], ['Wei Chen', 'Filed on Wei Chen.', undefined]);
      const empty = await loadMatch(demoConfig, {}, DEMO);
      assert.deepEqual(empty.view === 'list' ? [empty.documents, empty.message] : [], [[], 'Every read document is on a client.']);
      // Today: no document on no client, and the latest read names its client
      const today = await demoToday();
      assert.deepEqual([today.documentsUnmatched, today.unmatched, today.latestRead], [0, [], ['Wei Chen NOA 2024', 'Wei Chen NOA 2025', 'Chen Holdings Ltd T2 2025']]);
      const todayOpen = await handlePageToolCall([TODAY_PAGE], TODAY_OPEN_TOOL, {}, contextFor('http://127.0.0.1:9', true));
      assert.match(String(todayOpen.content[0].text), /0 documents with no client match/);
      // the client page and the lists
      assert.equal(await weiCount(), weiBefore + 1, 'one more on Wei\'s client page');
      const weiPage = await openClient(DEMO_CLIENT_SOURCE, 'Wei Chen');
      const labels = weiPage.view === 'client' ? weiPage.client.documents.map((document) => document.label) : [];
      assert.equal(new Set(labels).size, labels.length, `no two rows read the same: ${labels.join(', ')}`);
      const weiDocuments = String((await handleToolCall('client_documents', { client: 'Wei Chen' }, context)).content[0].text);
      assert.match(weiDocuments, new RegExp(`Wei Chen has ${weiBefore + 1} documents`), 'client_documents counts it for Wei');
      assert.equal(await onNoClient(), 0, 'list_documents has none on no client');

      // a second press files nothing more
      const again = await fileDocument(demoConfig, NOA, { kind: 'person', id: DEMO_IDS.wei }, DEMO);
      assert.deepEqual([again.filed, again.message], [false, 'Already filed on Wei Chen. Nothing was changed.']);
    });
  } finally {
    fresh();
  }
});

test('demo: the page\'s word is never taken: another client, a made-up document or a made-up client files nothing', async () => {
  fresh();
  try {
    await withDemoEnv(true, async () => {
      const wrong = await fileDocument(demoConfig, NOA, { kind: 'person', id: DEMO_IDS.lin }, DEMO);
      assert.deepEqual([wrong.filed, wrong.message], [false, 'That isn\'t the client WealFlow suggests for this document. Nothing was changed.']);
      const company = await fileDocument(demoConfig, NOA, { kind: 'company', id: DEMO_IDS.wei }, DEMO);
      assert.equal(company.filed, false);
      const madeUp = await fileDocument(demoConfig, fakeId('d0c09999'), { kind: 'person', id: DEMO_IDS.wei }, DEMO);
      assert.deepEqual([madeUp.filed, madeUp.message], [false, 'That document is no longer in WealFlow. Nothing was changed.']);
      // a document already on its client (one of Wei's own) is not filed again
      const own = (await demoFirmDocuments()).find((document) => document.personId === DEMO_IDS.wei);
      const onClient = await fileDocument(demoConfig, String(own?.id), { kind: 'person', id: DEMO_IDS.wei }, DEMO);
      assert.deepEqual([onClient.filed, onClient.message], [false, 'Already filed on Wei Chen. Nothing was changed.']);
      assert.equal(demoFilingOf(NOA), undefined);
      assert.equal((await demoToday()).documentsUnmatched, 1);
    });
  } finally {
    fresh();
  }
});

test('a person is filed only when the automatic attach would: never on a name alone, two with the same SIN, another name, another key or no name read', async () => {
  fresh();
  try {
    const wei = person(DEMO_IDS.wei, 'Wei', 'Chen', print('fake'), '1979-03-14');
    const SPACE = "A client's SIN on file was saved a different way, so WealFlow can't compare it here.";
    // what, the source, the client shown, what it rests on, why, the answer to File
    const cases: Array<[string, MatchSource, string, 'id' | 'name', string, string]> = [
      ['name and date of birth only', personSource(weiOnNotice({ sinFingerprint: undefined }), [wei]), 'Wei Chen', 'name', 'Same name and date of birth. A name is not proof.', NAME_ONLY_NOT_FILED],
      ['a different SIN, same name and birthday', personSource(weiOnNotice({ sinFingerprint: print('nope') }), [wei]), 'Wei Chen', 'name', 'Same name and date of birth. A name is not proof.', NAME_ONLY_NOT_FILED],
      ['two clients with the same SIN', personSource(weiOnNotice(), [wei, person(DEMO_IDS.lin, 'Lin', 'Chen', print('fake'))]), 'Wei Chen', 'id', '2 clients have this SIN on file.', NOT_SURE_NOT_FILED],
      ['the same SIN, another name on file', personSource(weiOnNotice(), [person(DEMO_IDS.lin, 'Lin', 'Chen', print('fake'))]), 'Lin Chen', 'id', 'The SIN matches the one on file, but the name on the document differs.', NOT_SURE_NOT_FILED],
      ['another client keyed another way (older key)', personSource(weiOnNotice(), [wei, person(DEMO_IDS.lin, 'Lin', 'Chen', { keyId: 'olderkey', hash: 'lind'.repeat(16) })]), 'Wei Chen', 'id', SPACE, NOT_SURE_NOT_FILED],
      ['the same SIN, no name read', personSource(weiOnNotice({ firstName: '', lastName: '' }), [wei]), 'Wei Chen', 'id', 'The SIN matches the one on file, but no name could be read on the document.', NOT_SURE_NOT_FILED],
    ];
    for (const [what, source, name, basis, why, refused] of cases) {
      const view = documentView(await loadMatch(demoConfig, { document: NOA }, DEMO, source));
      assert.deepEqual([view.suggestion?.client.name, view.suggestion?.strict, view.suggestion?.basis, view.suggestion?.why], [name, false, basis, why], what);
      assert.equal(view.message, `Possible match: ${name}. ${why} Confirm it in WealFlow.`, what);
      const told = matchOpenText(view);
      const line = basis === 'name' ? 'A name alone is never filed from the chat.' : 'WealFlow isn\'t sure, so it isn\'t filed from the chat.';
      // #1384: the demo has no WealFlow website, so the chat is given no link to one
      assert.ok(told.includes(line) && !told.includes('Its page in WealFlow') && !told.includes('http'), `${what}: ${told}`);
      const answer = await fileDocument(demoConfig, NOA, { kind: 'person', id: view.suggestion?.client.id ?? '' }, DEMO, source);
      assert.deepEqual([answer.filed, answer.message], [false, refused], what);
      assert.equal(demoFilingOf(NOA), undefined, what);
    }
    // two with the same SIN: the second one is counted
    assert.equal(documentView(await loadMatch(demoConfig, { document: NOA }, DEMO, cases[2][1])).others, 1);
    // a middle name on the document is the same person to the automatic attach (nameMatchByWords "similar"): filed
    const middle = personSource(weiOnNotice({ firstName: 'Wei Ming' }), [wei]);
    const similar = documentView(await loadMatch(demoConfig, { document: NOA }, DEMO, middle));
    assert.deepEqual([similar.suggestion?.strict, similar.suggestion?.basis], [true, 'id']);
    // no one on file matches: no suggestion, nothing to file, the link
    const none = documentView(await loadMatch(demoConfig, { document: NOA }, DEMO, personSource(weiOnNotice({ firstName: 'Mo', sinFingerprint: print('none') }), [person(DEMO_IDS.wei, 'Wei', 'Chen', print('fake'))])));
    assert.deepEqual([none.suggestion, none.message], [undefined, 'No client in WealFlow matches what this document says. Pick or make its client in WealFlow.']);
    const nothing = await fileDocument(demoConfig, NOA, { kind: 'person', id: DEMO_IDS.wei }, DEMO, personSource(undefined, []));
    assert.deepEqual([nothing.filed, nothing.message], [false, 'WealFlow has no client to suggest for this document. Nothing was changed.']);
    const filed = await fileDocument(demoConfig, NOA, { kind: 'person', id: DEMO_IDS.wei }, DEMO, middle);
    assert.equal(filed.filed, true);
  } finally {
    fresh();
  }
});

test('a company is filed only when the automatic attach would: the same business number and a read name that agrees; never on the number alone', async () => {
  fresh();
  try {
    const holdings = DEMO_IDS.holdings;
    const onFile = { id: holdings, name: 'Chen Holdings Ltd', businessNumber: businessNumber('8') };
    const strict = companySource({ name: 'Chen Holdings Ltd', businessNumber: businessNumber('8') }, [onFile, { id: fakeId('cccc0002'), name: 'Other Ventures Inc', businessNumber: businessNumber('7') }]);
    const view = documentView(await loadMatch(demoConfig, { document: T2_DOCUMENT }, DEMO, strict));
    assert.deepEqual([view.document.label, view.suggestion?.client.name, view.suggestion?.strict, view.suggestion?.why], ['T2 2025', 'Chen Holdings Ltd', true, 'The business number on the document matches the one on file, and so does the name.']);
    // another legal form is the same company to the automatic attach (companyNameMatch): filed
    const otherForm = documentView(await loadMatch(demoConfig, { document: T2_DOCUMENT }, DEMO, companySource({ name: 'Chen Holdings Inc', businessNumber: businessNumber('8') }, [onFile])));
    assert.equal(otherForm.suggestion?.strict, true);
    const cases: Array<[string, MatchSource, 'id' | 'name', string, string]> = [
      ['same name, no number on file', companySource({ name: 'Chen Holdings Ltd', businessNumber: businessNumber('8') }, [{ ...onFile, businessNumber: null }]), 'name', 'Same company name. A name is not proof.', NAME_ONLY_NOT_FILED],
      ['a close name, no number read', companySource({ name: 'Chen Holdings' }, [{ ...onFile, businessNumber: null }]), 'name', '', NAME_ONLY_NOT_FILED],
      ['two with the same number', companySource({ name: 'Chen Holdings Ltd', businessNumber: businessNumber('8') }, [
        onFile,
        { id: fakeId('cccc0003'), name: 'Chen Holdings Ltd (old)', businessNumber: `${businessNumber('8').slice(0, 9)}RT0001` },
      ]), 'id', '2 clients have this business number on file.', NOT_SURE_NOT_FILED],
      ['the same number, another name', companySource({ name: 'Quillfern Bakery Inc', businessNumber: businessNumber('8') }, [onFile]), 'id', 'The business number matches the one on file, but the name on the document differs.', NOT_SURE_NOT_FILED],
      ['the number alone, no name read', companySource({ businessNumber: businessNumber('8') }, [onFile]), 'id', 'The business number matches the one on file, but no name could be read on the document.', NOT_SURE_NOT_FILED],
      ['the number, a name of no letters', companySource({ name: '--', businessNumber: businessNumber('8') }, [onFile]), 'id', 'The business number matches the one on file, but no name could be read on the document.', NOT_SURE_NOT_FILED],
    ];
    for (const [what, source, basis, why, refused] of cases) {
      const shown = documentView(await loadMatch(demoConfig, { document: T2_DOCUMENT }, DEMO, source));
      assert.deepEqual([shown.suggestion?.client.id, shown.suggestion?.strict, shown.suggestion?.basis], [holdings, false, basis], what);
      if (why !== '') assert.equal(shown.suggestion?.why, why, what);
      const answer = await fileDocument(demoConfig, T2_DOCUMENT, { kind: 'company', id: holdings }, DEMO, source);
      assert.deepEqual([answer.filed, answer.message], [false, refused], what);
    }
    assert.equal(demoFilingOf(T2_DOCUMENT), undefined);
    const filed = await fileDocument(demoConfig, T2_DOCUMENT, { kind: 'company', id: holdings }, DEMO, strict);
    assert.deepEqual([filed.filed, filed.client?.name], [true, 'Chen Holdings Ltd']);
    assert.equal(demoFilingOf(T2_DOCUMENT)?.kind, 'company');
    const twice = await fileDocument(demoConfig, T2_DOCUMENT, { kind: 'company', id: holdings }, DEMO, strict);
    assert.deepEqual([twice.filed, twice.message], [false, 'This document was filed already. Nothing was changed.']);
    // the model and the page never get the number
    assert.ok(!JSON.stringify(view).includes(businessNumber('8').slice(0, 9)));
  } finally {
    fresh();
  }
});

test('a family the automatic attach doesn\'t file by itself (a slip, TAX_FORM) is never filed from the chat, even on a sure SIN', async () => {
  fresh();
  try {
    const wei = person(DEMO_IDS.wei, 'Wei', 'Chen', print('fake'), '1979-03-14');
    const SLIP = fakeId('d0c0e301');
    const slipSource = sourceWith({
      documents: async () => [...demoFirmDocuments(), { id: SLIP, documentFamily: 'TAX_FORM', year: 2025, status: 'READY', pagesReadAt: '2026-12-08T11:00:00Z', personId: null, companyId: null }],
      identity: (id) => (id === SLIP ? weiOnNotice() : undefined),
      people: async () => ({ records: [wei], complete: true }),
    });
    const view = documentView(await loadMatch(demoConfig, { document: SLIP }, DEMO, slipSource));
    const why = 'WealFlow doesn\'t file this kind of document by itself, so a person confirms its client.';
    assert.deepEqual([view.suggestion?.client.name, view.suggestion?.strict, view.suggestion?.basis, view.suggestion?.why], ['Wei Chen', false, 'id', why]);
    const answer = await fileDocument(demoConfig, SLIP, { kind: 'person', id: DEMO_IDS.wei }, DEMO, slipSource);
    assert.deepEqual([answer.filed, answer.message], [false, NOT_SURE_NOT_FILED]);
    assert.equal(demoFilingOf(SLIP), undefined);
    // the same document as a notice is filed: only the family differs
    assert.equal(documentView(await loadMatch(demoConfig, { document: NOA }, DEMO, personSource(weiOnNotice(), [wei]))).suggestion?.strict, true);
    // the switch is the engine's own settings line, and a kind it files the other way round is off too
    assert.deepEqual([autoFamily('TAX_FORM', 'person'), autoFamily('NOA', 'person'), autoFamily('T1', 'person'), autoFamily('T2', 'company'), autoFamily('T2', 'person'), autoFamily('NOA', 'company'), autoFamily('', 'person')], [false, true, true, true, false, false, false]);
  } finally {
    fresh();
  }
});

test('a client list cut short or not read waits: "only one client has this key" is never taken from part of the list', async () => {
  fresh();
  try {
    const wei = person(DEMO_IDS.wei, 'Wei', 'Chen', print('fake'), '1979-03-14');
    const WHOLE = 'WealFlow couldn\'t read its whole client list, so it can\'t be sure only one client has this';
    const cut = sourceWith({ identity: (id) => (id === NOA ? weiOnNotice() : undefined), people: async () => ({ records: [wei], complete: false }) });
    const cutView = documentView(await loadMatch(demoConfig, { document: NOA }, DEMO, cut));
    assert.deepEqual([cutView.suggestion?.client.name, cutView.suggestion?.strict, cutView.suggestion?.why], ['Wei Chen', false, `${WHOLE} SIN.`]);
    assert.deepEqual(Object.values(await fileDocument(demoConfig, NOA, { kind: 'person', id: DEMO_IDS.wei }, DEMO, cut)).slice(0, 2), [false, NOT_SURE_NOT_FILED]);
    const failed = sourceWith({ identity: (id) => (id === NOA ? weiOnNotice() : undefined), people: async () => { throw new Error('read failed'); } });
    const failedView = documentView(await loadMatch(demoConfig, { document: NOA }, DEMO, failed));
    assert.deepEqual([failedView.suggestion, failedView.message], [undefined, 'WealFlow couldn\'t read its clients just now, so it can\'t suggest one. Try again, or match it in WealFlow.']);
    assert.equal((await fileDocument(demoConfig, NOA, { kind: 'person', id: DEMO_IDS.wei }, DEMO, failed)).filed, false);
    // a company the same way
    const onFile = { id: DEMO_IDS.holdings, name: 'Chen Holdings Ltd', businessNumber: businessNumber('8') };
    const cutCompanies = sourceWith({ ...companySource({ name: 'Chen Holdings Ltd', businessNumber: businessNumber('8') }, [onFile]), companies: async () => ({ records: [onFile], complete: false }) });
    const companyView = documentView(await loadMatch(demoConfig, { document: T2_DOCUMENT }, DEMO, cutCompanies));
    assert.deepEqual([companyView.suggestion?.strict, companyView.suggestion?.why], [false, `${WHOLE} business number.`]);
    assert.equal((await fileDocument(demoConfig, T2_DOCUMENT, { kind: 'company', id: DEMO_IDS.holdings }, DEMO, cutCompanies)).filed, false);
    const failedCompanies = sourceWith({ ...cutCompanies, companies: async () => { throw new Error('read failed'); } });
    assert.equal(documentView(await loadMatch(demoConfig, { document: T2_DOCUMENT }, DEMO, failedCompanies)).suggestion, undefined);
    assert.equal(demoFilingOf(NOA), undefined);
    assert.equal(demoFilingOf(T2_DOCUMENT), undefined);
    // the whole list: filed
    assert.equal((await fileDocument(demoConfig, NOA, { kind: 'person', id: DEMO_IDS.wei }, DEMO, personSource(weiOnNotice(), [wei]))).filed, true);
  } finally {
    fresh();
  }
});

test('the link to WealFlow: http or https only, no control character, the origin and path only, the id encoded', () => {
  const config = contextFor('https://crm.example.test/').config;
  const at = (base: string | undefined, id = NOA) => websiteLink(config, id, base === undefined ? {} : { WEALFLOW_WEBSITE_URL: base });
  assert.equal(at(undefined), `https://crm.example.test/object/extractedDocument/${NOA}`);
  assert.equal(at('https://app.example.test/wealflow/'), `https://app.example.test/wealflow/object/extractedDocument/${NOA}`);
  // a query or fragment on the base is dropped, never carried into the link
  assert.equal(at('https://app.example.test/login?next='), `https://app.example.test/login/object/extractedDocument/${NOA}`);
  assert.equal(at('https://app.example.test/#'), `https://app.example.test/object/extractedDocument/${NOA}`);
  // anything else falls back to the CRM's own address
  for (const bad of ['javascript:alert(1)', 'java\nscript:alert(1)', '\njavascript:alert(1)', 'https://app.example.test/\nx', 'https://app.exa\tmple.test/', 'data:text/html,x', 'ftp://app.example.test/', 'app.example.test', '//app.example.test']) {
    assert.equal(at(bad), `https://crm.example.test/object/extractedDocument/${NOA}`, JSON.stringify(bad));
  }
  // the id is one path part, encoded
  assert.equal(at(undefined, '../../admin?x=1#y'), 'https://crm.example.test/object/extractedDocument/..%2F..%2Fadmin%3Fx%3D1%23y');
  // no usable address at all: no link
  assert.equal(websiteLink(contextFor('javascript:alert(1)').config, NOA, {}), '');
  // #1384: demo mode has no WealFlow website: no link, whatever address is set or the flag says
  assert.equal(websiteLink(contextFor('https://crm.example.test/', true).config, NOA, { WEALFLOW_WEBSITE_URL: 'https://app.example.test/' }), '');
  assert.equal(websiteLink(config, NOA, { ...DEMO, WEALFLOW_WEBSITE_URL: 'https://app.example.test/' }), '');
});

// ---------- with the CRM ----------

const P_AVERY = fakeId('aaaa0001');
const D_LOOSE = fakeId('d0c0a001');
const D_FILED = fakeId('d0c0a002');
const FAKE: FakeData = {
  people: [{ id: P_AVERY, name: { firstName: 'Avery', lastName: 'Example' }, city: 'Victoria', dateOfBirth: '1980-01-02' }],
  companies: [],
  extractedDocuments: [
    { id: D_LOOSE, documentFamily: 'NOA', year: 2024, status: 'READY', pagesReadAt: '2026-12-06T09:00:00Z', personId: null, companyId: null },
    { id: D_FILED, documentFamily: 'T1', year: 2024, status: 'READY', pagesReadAt: '2026-12-05T09:00:00Z', personId: P_AVERY, companyId: null },
    { id: fakeId('d0c0a003'), documentFamily: 'T4', year: 2024, status: 'PROCESSING', pagesReadAt: null, personId: null, companyId: null },
  ],
};

test('with the CRM: Match only reads; it links each document to WealFlow to confirm, and filing is not connected (no CRM call at all), and says so', async () => {
  const crm = await startFakeCrm(FAKE);
  try {
    await withDemoEnv(false, async () => {
      const context = contextFor(crm.url);
      const list = await loadMatch(context.config, {}, NO_DEMO);
      assert.deepEqual(list.view === 'list' ? [list.documents.map((document) => document.id), list.filing] : [], [[D_LOOSE], 'not-connected']);
      const view = documentView(await loadMatch(context.config, { document: D_LOOSE }, NO_DEMO));
      assert.deepEqual([view.message, view.suggestion, view.filing, view.website], [MATCH_ON_WEBSITE, undefined, 'not-connected', `${crm.url}/object/extractedDocument/${D_LOOSE}`]);
      const onAvery = documentView(await loadMatch(context.config, { document: D_FILED }, NO_DEMO));
      assert.deepEqual([onAvery.filedOn?.name, onAvery.message], ['Avery Example', 'Filed on Avery Example.']);
      // the website's own address when it isn't where the API is; only http or https
      assert.equal(websiteLink(context.config, D_LOOSE, { WEALFLOW_WEBSITE_URL: 'https://app.example.test/' }), `https://app.example.test/object/extractedDocument/${D_LOOSE}`);
      assert.equal(websiteLink(context.config, D_LOOSE, { WEALFLOW_WEBSITE_URL: 'javascript:alert(1)' }), `${crm.url}/object/extractedDocument/${D_LOOSE}`);

      const opened = await handlePageToolCall([MATCH_PAGE], MATCH_OPEN_TOOL, { document: 'NOA 2024' }, context);
      assert.equal(opened.content[0].text, `Match page open for NOA 2024. ${MATCH_ON_WEBSITE} Its page in WealFlow: ${crm.url}/object/extractedDocument/${D_LOOSE}`);
      assert.equal((opened.structuredContent as Record<string, unknown>).document, D_LOOSE);
      const before = crm.urls.length;
      const filed = await handlePageToolCall([MATCH_PAGE], MATCH_FILE_TOOL, { documentId: D_LOOSE, clientKind: 'person', clientId: P_AVERY, pageToken: keyOf(opened) }, context);
      const answer = filed.structuredContent as unknown as FileAnswer;
      assert.deepEqual([answer.filed, answer.message], [false, MATCH_NOT_CONNECTED]);
      assert.equal(filed.content[0].text, `Not filed: ${MATCH_NOT_CONNECTED}`);
      assert.equal(crm.urls.length, before, 'no CRM request at all for filing');
      assert.ok(crm.methods.every((method) => method === 'GET'));
      const list2 = await handlePageToolCall([MATCH_PAGE], MATCH_OPEN_TOOL, {}, context);
      assert.equal(list2.content[0].text, 'Match page open: 1 document is on no client (NOA 2024). The advisor picks one on the page.');
      const missing = await handlePageToolCall([MATCH_PAGE], MATCH_OPEN_TOOL, { document: fakeId('d0c0ffff') }, context);
      assert.deepEqual([missing.content[0].text, (missing.structuredContent as Record<string, unknown>).message], ['No document has that id.', 'No document has that id.']);
    });
  } finally {
    await crm.stop();
  }
});

test('demo mode never calls the CRM, for open, load and file', async () => {
  const crm = await startFakeCrm(FAKE);
  fresh();
  try {
    await withDemoEnv(true, async () => {
      const context = contextFor(crm.url, true);
      const opened = await handlePageToolCall([MATCH_PAGE], MATCH_OPEN_TOOL, {}, context);
      await handlePageToolCall([MATCH_PAGE], MATCH_LOAD_TOOL, { document: NOA, pageToken: keyOf(opened) }, context);
      const filed = await handlePageToolCall([MATCH_PAGE], MATCH_FILE_TOOL, { documentId: NOA, clientKind: 'person', clientId: DEMO_IDS.wei, pageToken: keyOf(opened) }, context);
      assert.equal(filed.content[0].text, 'Filed on Wei Chen.');
      assert.equal(crm.urls.length, 0);
    });
  } finally {
    fresh();
    await crm.stop();
  }
});

test('the page-only tools refuse a call without the page key or with a made-up one; filing checks its ids', async () => {
  fresh();
  try {
    await withDemoEnv(true, async () => {
      const context = contextFor('http://127.0.0.1:9', true);
      const opened = await handlePageToolCall([MATCH_PAGE], MATCH_OPEN_TOOL, { document: 'NOA 2024' }, context);
      const file = { documentId: NOA, clientKind: 'person', clientId: DEMO_IDS.wei };
      for (const [name, args] of [[MATCH_LOAD_TOOL, { document: NOA }], [MATCH_FILE_TOOL, file]] as const) {
        assert.equal((await handlePageToolCall([MATCH_PAGE], name, { ...args }, context)).isError, true, `${name} without a key`);
        assert.equal((await handlePageToolCall([MATCH_PAGE], name, { ...args, pageToken: 'made-up' }, context)).isError, true, `${name} with a made-up key`);
      }
      assert.equal(demoFilingOf(NOA), undefined, 'nothing filed');
      // #1372: words for the document are not the document the page was opened for
      const words = await handlePageToolCall([MATCH_PAGE], MATCH_FILE_TOOL, { ...file, documentId: 'NOA 2024', pageToken: keyOf(opened) }, context);
      assert.deepEqual([words.isError, words.content[0].text], [true, MATCH_OTHER_DOCUMENT]);
      for (const bad of [{ ...file, clientKind: 'robot' }, { ...file, clientId: 'Wei Chen' }]) {
        await assert.rejects(handlePageToolCall([MATCH_PAGE], MATCH_FILE_TOOL, { ...bad, pageToken: keyOf(opened) }, context), /Invalid arguments/);
      }
      assert.equal(demoFilingOf(NOA), undefined);
    });
  } finally {
    fresh();
  }
});

test('the model is told the document, the client by name and why in words, never what the document says (date of birth, fingerprint)', async () => {
  fresh();
  try {
    await withDemoEnv(true, async () => {
      const context = contextFor('http://127.0.0.1:9', true);
      const opened = await handlePageToolCall([MATCH_PAGE], MATCH_OPEN_TOOL, { document: 'NOA 2024' }, context);
      assert.equal(opened.content[0].text, `Match page open for NOA 2024. WealFlow suggests Wei Chen. The SIN on the document matches the one on file, and so does the name. Nothing is filed until the advisor presses File on the page (demo: only the demo changes).`, 'the demo gives no link to a WealFlow website');
      const { wealflowPageToken, ...data } = opened.structuredContent as Record<string, unknown>;
      assert.ok(typeof wealflowPageToken === 'string');
      assert.deepEqual(data, { document: NOA }, 'the opener gives the page only the document id');
      const loaded = await handlePageToolCall([MATCH_PAGE], MATCH_LOAD_TOOL, { document: NOA, pageToken: keyOf(opened) }, context);
      assert.equal(loaded.content[0].text, 'Match page for NOA 2024.');
      const filed = await handlePageToolCall([MATCH_PAGE], MATCH_FILE_TOOL, { documentId: NOA, clientKind: 'person', clientId: DEMO_IDS.wei, pageToken: keyOf(opened) }, context);
      for (const result of [opened, loaded, filed]) {
        const all = JSON.stringify([result.content, result.structuredContent]);
        for (const value of ['1979', 'demofake', 'fakefake', 'sinFingerprint', 'dateOfBirth', 'hash']) assert.ok(!all.includes(value), `not told ${value}`);
      }
    });
  } finally {
    fresh();
  }
});

test('over stdio in demo mode: open, load and file on the Match page, then Today and the client page show it on Wei Chen; nothing goes to stderr', async () => {
  const crm = await startFakeCrm(FAKE);
  const server = startStdio({ WEALFLOW_MCP_DEMO: '1', WEALFLOW_API_URL: crm.url });
  try {
    const started = (await server.initialize()).result as { instructions: string };
    // the rules the model reads agree with what the pages do: nothing it calls changes anything; the page's own button does
    assert.ok(started.instructions.includes('4. No tool you call deletes, merges, approves, edits or creates anything, or touches a SIN.'), started.instructions);
    assert.ok(started.instructions.includes('Check values, Edit, New client and Match change things only when the advisor presses the page\'s own button; nothing is ever merged.'));
    assert.ok(!started.instructions.includes('no tool creates a client from chat'));
    assert.ok(started.instructions.length < 2000);
    const tools = ((await server.request('tools/list')).result as { tools: Array<{ name: string; _meta?: { ui?: { visibility?: string[] } } }> }).tools;
    assert.ok(tools.some((tool) => tool.name === MATCH_OPEN_TOOL));
    assert.deepEqual(tools.find((tool) => tool.name === MATCH_FILE_TOOL)?._meta?.ui?.visibility, ['app']);
    const read = (await server.request('resources/read', { uri: MATCH_PAGE_URI })).result as { contents: Array<{ mimeType: string }> };
    assert.equal(read.contents[0].mimeType, PAGE_MIME_TYPE);
    const opened = await server.call(MATCH_OPEN_TOOL, {});
    assert.equal(opened.content[0].text, 'Match page open: 1 document is on no client (NOA 2024). The advisor picks one on the page.');
    const pageToken = opened._meta['wealflow/pageToken'];
    const view = (await server.call(MATCH_LOAD_TOOL, { document: NOA, pageToken })).structuredContent as unknown as MatchView;
    assert.equal(documentView(view).suggestion?.strict, true);
    const filed = await server.call(MATCH_FILE_TOOL, { documentId: NOA, clientKind: 'person', clientId: DEMO_IDS.wei, pageToken });
    assert.equal(filed.content[0].text, 'Filed on Wei Chen.');
    const today = await server.call(TODAY_OPEN_TOOL, {});
    assert.match(today.content[0].text, /0 documents with no client match/);
    const documents = await server.call('client_documents', { client: 'Wei Chen' });
    assert.match(documents.content[0].text, /Wei Chen has 4 documents/);
    assert.equal(crm.urls.length, 0, 'demo mode never called the CRM');
    assert.equal(server.ownStderr(), 'wealflow-mcp pages: chat app "test", shows pages: yes\n');
  } finally {
    server.stop();
    await crm.stop();
  }
});

// ---------- the page itself, on a stand-in DOM and chat app ----------

const WEI = { id: DEMO_IDS.wei, kind: 'person', name: 'Wei Chen', note: 'Person · Burnaby' };
const DOC = { id: NOA, label: 'NOA 2024', form: 'Notice of assessment', year: '2024', read: 'Dec 7, 2026' };
const LIST_VIEW = { view: 'list', documents: [DOC], more: false, message: '', filing: 'demo' };
const STRICT_VIEW = { view: 'document', document: DOC, suggestion: { client: WEI, strict: true, basis: 'id', why: 'The SIN on the document matches the one on file, and so does the name.' }, others: 0, message: 'WealFlow suggests Wei Chen.', website: LINK, filing: 'demo' };
const FILED_VIEW = { view: 'document', document: DOC, filedOn: WEI, others: 0, message: 'Filed on Wei Chen.', website: LINK, filing: 'demo' };
const NAME_VIEW = { ...STRICT_VIEW, suggestion: { client: WEI, strict: false, basis: 'name', why: 'Same name and date of birth. A name is not proof.' }, others: 2, message: 'Possible match: Wei Chen.' };
const FILED_ANSWER = answerData({ filed: true, message: 'Filed on Wei Chen via chat. Demo: only the demo changed, nothing in WealFlow.', client: WEI });

// the stand-in server: the list, the document, and the document filed once File was pressed
const matchAnswers = (document: Record<string, unknown> = STRICT_VIEW, fileAnswer: unknown = FILED_ANSWER): Answer => {
  let filed = false;
  return (call) => {
    if (call.name === MATCH_FILE_TOOL) {
      filed = (fileAnswer as { structuredContent?: { filed?: boolean } }).structuredContent?.filed === true;
      return fileAnswer;
    }
    if (call.arguments.document === '') return answerData(LIST_VIEW);
    return answerData(filed ? FILED_VIEW : document);
  };
};

test('from the list: Match opens the document, File on Wei Chen files it, and the page shows "Filed on Wei Chen" with Open client page', async () => {
  const { page, calls, settle, button, buttons, messages } = runPage(MATCH_PAGE, matchAnswers(), openerResult({ document: '' }), { message: {} });
  await settle();
  assert.ok(page.textContent.includes('Documents with no client'));
  assert.ok(page.textContent.includes('Pick a document to see the client WealFlow suggests.'));
  assert.ok(page.textContent.includes('NOA 2024') && page.textContent.includes('Read Dec 7, 2026'));
  assert.equal(button('Match').attrs['aria-label'], 'Match NOA 2024');
  button('Match').click();
  await settle();
  assert.deepEqual([calls.at(-1)?.name, calls.at(-1)?.arguments.document], [MATCH_LOAD_TOOL, NOA]);
  assert.ok(page.textContent.includes('Notice of assessment · 2024 · read Dec 7, 2026'));
  assert.ok(page.textContent.includes('Suggested client') && page.textContent.includes('Person · Burnaby'));
  const file = button('File on Wei Chen');
  assert.ok(file.className.split(' ').includes('pri'));
  assert.equal(buttons().filter((node) => node.className.split(' ').includes('pri')).length, 1, 'one primary action');
  assert.ok(file.focused, 'focus on the action');
  assert.ok(!page.textContent.includes('Name only'));
  file.click();
  await settle();
  const fileArgs = calls.find((call) => call.name === MATCH_FILE_TOOL)?.arguments ?? {};
  assert.deepEqual([fileArgs.documentId, fileArgs.clientKind, fileArgs.clientId], [NOA, 'person', DEMO_IDS.wei]);
  assert.ok(page.textContent.includes('Filed on Wei Chen'), page.textContent);
  assert.ok(page.textContent.includes('Filed on Wei Chen via chat. Demo: only the demo changed, nothing in WealFlow.'));
  assert.ok(!buttons().some((node) => node.textContent.startsWith('File on')), 'no File once filed');
  button('Open client page').click();
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(messages('ui/message'))), [{ role: 'user', content: [{ type: 'text', text: `Show me the WealFlow client page for Wei Chen (client id ${DEMO_IDS.wei}).` }] }]);
  button('All documents with no client').click();
  await settle();
  assert.ok(page.textContent.includes('Documents with no client'));
});

test('a name-only match shows "Name only", no File, and Confirm in WealFlow opens the document\'s link; without link support the page shows it to copy', async () => {
  const opened = runPage(MATCH_PAGE, matchAnswers(NAME_VIEW), openerResult({ document: NOA }), { openLinks: {} });
  await opened.settle();
  assert.ok(opened.page.textContent.includes('Name only') && opened.page.textContent.includes('Possible match'));
  assert.ok(!opened.buttons().some((node) => node.textContent.startsWith('File on')));
  assert.ok(opened.page.textContent.includes('A name alone is never filed from the chat.'));
  assert.ok(opened.page.textContent.includes('2 more clients came close.'));
  const confirm = opened.button('Confirm in WealFlow');
  assert.ok(confirm.className.split(' ').includes('pri') && confirm.focused);
  confirm.click();
  await opened.settle();
  assert.deepEqual(JSON.parse(JSON.stringify(opened.messages('ui/open-link'))), [{ url: LINK }]);
  assert.ok(opened.page.textContent.includes('Opened in your browser.'));
  assert.equal(opened.calls.filter((call) => call.name === MATCH_FILE_TOOL).length, 0);

  for (const [what, capabilities, hostAnswer] of [['no link support', {}, {}], ['the chat app says no', { openLinks: {} }, { isError: true }]] as const) {
    const run = runPage(MATCH_PAGE, matchAnswers(NAME_VIEW), openerResult({ document: NOA }), capabilities, hostAnswer);
    await run.settle();
    run.button('Confirm in WealFlow').click();
    await run.settle();
    assert.equal(run.control('mt-link').value, LINK, what);
    assert.equal(run.control('mt-link').attrs['aria-label'], 'Link to this document in WealFlow', what);
    assert.ok(run.page.textContent.includes('Open this link in your browser:'), what);
  }
});

test('a signed ID WealFlow isn\'t sure of shows "Not sure" with the real reason, never "Name only"; no File', async () => {
  const unsure = { ...STRICT_VIEW, suggestion: { client: WEI, strict: false, basis: 'id', why: '2 clients have this SIN on file.' }, others: 1, message: 'Possible match: Wei Chen.' };
  const { page, settle, button, buttons } = runPage(MATCH_PAGE, matchAnswers(unsure), openerResult({ document: NOA }), { openLinks: {} });
  await settle();
  assert.ok(page.textContent.includes('Not sure') && !page.textContent.includes('Name only'));
  assert.ok(page.textContent.includes('2 clients have this SIN on file.'));
  assert.ok(page.textContent.includes('WealFlow files from the chat only when it is sure.'));
  assert.ok(!page.textContent.includes('A name alone'));
  assert.ok(!buttons().some((node) => node.textContent.startsWith('File on')));
  assert.ok(button('Confirm in WealFlow').className.split(' ').includes('pri'));
  // and no link at all when WealFlow's address isn't usable: no button to a broken link
  const noLink = runPage(MATCH_PAGE, matchAnswers({ ...unsure, website: '' }), openerResult({ document: NOA }), { openLinks: {} });
  await noLink.settle();
  assert.ok(!noLink.buttons().some((node) => node.textContent === 'Confirm in WealFlow'));
});

test('with the CRM the page shows no File: a strict match points to WealFlow; a document on no suggestion gets Open in WealFlow', async () => {
  const real = runPage(MATCH_PAGE, matchAnswers({ ...STRICT_VIEW, filing: 'not-connected' }), openerResult({ document: NOA }));
  await real.settle();
  assert.ok(!real.buttons().some((node) => node.textContent.startsWith('File on')));
  assert.ok(real.page.textContent.includes(MATCH_SAVING_OFF_NOTE));
  assert.ok(real.button('Open in WealFlow').className.split(' ').includes('pri'));
  const bare = runPage(MATCH_PAGE, matchAnswers({ view: 'document', document: DOC, others: 0, message: MATCH_ON_WEBSITE, website: LINK, filing: 'not-connected' }), openerResult({ document: NOA }));
  await bare.settle();
  assert.ok(bare.page.textContent.includes(MATCH_ON_WEBSITE));
  assert.ok(bare.button('Open in WealFlow').focused);
  const list = runPage(MATCH_PAGE, () => answerData({ ...LIST_VIEW, filing: 'not-connected', more: true }), openerResult({ document: '' }));
  await list.settle();
  assert.ok(list.page.textContent.includes(MATCH_SAVING_OFF_NOTE));
  assert.ok(list.page.textContent.includes('More are waiting than are listed here.'));
});

test('a refused filing says why on the page and keeps the document as it was', async () => {
  const refused = answerData({ filed: false, message: NAME_ONLY_NOT_FILED });
  const { page, settle, button } = runPage(MATCH_PAGE, matchAnswers(STRICT_VIEW, refused), openerResult({ document: NOA }));
  await settle();
  button('File on Wei Chen').click();
  await settle();
  assert.ok(page.textContent.includes(NAME_ONLY_NOT_FILED));
  assert.ok(button('File on Wei Chen'), 'still there to read, nothing filed');
});

test('loading, error, an empty list, a missing document and a message from the opener each show a clear line; Retry loads again', async () => {
  let answer: unknown = { isError: true, content: [{ type: 'text', text: 'Error: WealFlow could not be reached.' }] };
  const { page, settle, button } = runPage(MATCH_PAGE, () => answer, openerResult({ document: NOA }));
  assert.ok(page.textContent.includes('Connecting to the chat app...'));
  await settle();
  assert.ok(page.textContent.includes('Error: WealFlow could not be reached.'));
  answer = answerData(STRICT_VIEW);
  button('Retry').click();
  await settle();
  assert.ok(page.textContent.includes('File on Wei Chen'));
  const empty = runPage(MATCH_PAGE, () => answerData({ ...LIST_VIEW, documents: [], message: 'Every read document is on a client.' }), openerResult({ document: '' }));
  await empty.settle();
  assert.ok(empty.page.textContent.includes('Every read document is on a client.'));
  const missing = runPage(MATCH_PAGE, () => answerData({ view: 'none', message: 'No document has that id.' }), openerResult({ document: fakeId('d0c0ffff') }));
  await missing.settle();
  assert.ok(missing.page.textContent.includes('No document has that id.'));
  const none = runPage(MATCH_PAGE, () => answerData(LIST_VIEW), openerResult({ message: 'No document has that id.' }));
  await none.settle();
  assert.ok(none.page.textContent.includes('No document has that id.'));
  assert.equal(none.calls.length, 0);
});

test('the Match page is sealed, builds the page only through the frame helper, calls only its own tools, and has no merge or delete', () => {
  const html = MATCH_PAGE.html();
  assert.ok(html.includes("default-src 'none'"));
  assert.ok(!/https?:|\/\/[a-z0-9]/i.test(html));
  assert.ok(!/\d{9}/.test(html));
  const own = ownScript(MATCH_PAGE);
  for (const banned of ['createElement', 'setAttribute', 'innerHTML', '.href =', '.src =', 'location', 'window.open', '<script', '<a ', '<img', '<iframe', 'delete', 'merge_', '_merge']) {
    assert.ok(!own.includes(banned), `page script has no ${banned}`);
  }
  assert.deepEqual([...new Set([...own.matchAll(/callTool\('([a-z_]+)'/g)].map((match) => match[1]))].sort(), [MATCH_FILE_TOOL, MATCH_LOAD_TOOL].sort());
  // links leave only through the chat app's ui/open-link, which asks the person
  assert.deepEqual([...new Set([...own.matchAll(/w\.request\('([a-z/-]+)'/g)].map((match) => match[1]))].sort(), ['ui/message', 'ui/open-link']);
});
