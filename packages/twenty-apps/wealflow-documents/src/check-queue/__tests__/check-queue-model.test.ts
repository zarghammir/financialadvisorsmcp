import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { CHECK_QUEUE_FRONT_COMPONENT_ID, CHECK_QUEUE_PAGE_LAYOUT_ID } from '../check-queue-ids.ts';
import { IDS_PER_READ, inReads, pageLayoutIdOf, PENDING_TO_CHECK, type QueueDocument, queueRows, queueSummaryWords } from '../check-queue-model.ts';
import { UPLOAD_PAGE_LAYOUT_ID } from '../../upload/upload-ids.ts';
import { NOT_A_BLANK_LINE } from '../../clients/clients-model.ts';

const document = (overrides: Partial<QueueDocument>): QueueDocument => ({
  id: 'doc-a',
  name: 'made-up-file.pdf',
  status: 'READY',
  createdAt: '2026-01-01T00:00:00.000Z',
  person: { name: { firstName: 'Ada', lastName: 'Example' } },
  ...overrides,
});

describe('which documents wait to be checked', () => {
  it('asks the server for PENDING values that are not a blank line, as Clients and Upload count them', () => {
    assert.deepEqual(PENDING_TO_CHECK.and[0], { status: { eq: 'PENDING' } });
    assert.match(JSON.stringify(PENDING_TO_CHECK.and[1]), /"neq":"blank"/);
    // assert.doesNotMatch(JSON.stringify(PENDING_TO_CHECK), /holdReason/);
    // #1230: the same filter Clients and Upload read with, which lets through a blank whose reason asks a check
    assert.equal(PENDING_TO_CHECK.and[1], NOT_A_BLANK_LINE);
  });

  it('reads the documents in lists the server takes', () => {
    const ids = Array.from({ length: IDS_PER_READ * 2 + 1 }, (_, index) => `doc-${index}`);
    const reads = inReads(ids);
    assert.deepEqual(reads.map((read) => read.length), [IDS_PER_READ, IDS_PER_READ, 1]);
    assert.deepEqual(reads.flat(), ids);
    assert.deepEqual(inReads([]), []);
    // one read asks for every listed id at once, and Upload's document read stops at 100
    assert.ok(IDS_PER_READ <= 100);
  });

  it('lists only read documents with a count, whose-is-it first, then the longest waiting', () => {
    const rows = queueRows(
      [
        document({ id: 'doc-new', createdAt: '2026-03-01T00:00:00.000Z' }),
        document({ id: 'doc-old', createdAt: '2026-01-01T00:00:00.000Z', title: 'T1 2024' }),
        document({ id: 'doc-nobody', createdAt: '2026-04-01T00:00:00.000Z', person: null }),
        document({ id: 'doc-reading', status: 'PROCESSING' }),
        document({ id: 'doc-none' }),
      ],
      { 'doc-new': 1, 'doc-old': 12, 'doc-nobody': 3, 'doc-reading': 4 },
    );
    assert.deepEqual(rows.map((row) => row.id), ['doc-nobody', 'doc-old', 'doc-new']);
    assert.deepEqual(rows.map((row) => row.statusWords), ['Needs a client · 3 lines', 'To check · 12 lines', 'To check · 1 line']);
    assert.deepEqual(rows.map((row) => row.group), ['needsClient', 'toCheck', 'toCheck']);
    assert.deepEqual(rows.map((row) => row.personName), [null, 'Ada Example', 'Ada Example']);
    assert.equal(rows[1].title, 'T1 2024');
  });

  it('names a company the document is for', () => {
    const [row] = queueRows([document({ person: null, company: { name: 'Made-up Holdings' } })], { 'doc-a': 2 });
    assert.equal(row.companyName, 'Made-up Holdings');
    assert.equal(row.statusWords, 'To check · 2 lines');
  });

  it('says how many documents and lines wait, and when none do', () => {
    assert.equal(queueSummaryWords([{ toCheck: 3 }, { toCheck: 9 }]), '2 documents · 12 lines to check');
    assert.equal(queueSummaryWords([{ toCheck: 1 }]), '1 document · 1 line to check');
    assert.equal(queueSummaryWords([]), 'Nothing is waiting to be checked.');
  });
});

describe('the way to the Upload page', () => {
  it('finds this workspace’s id for the page by its universal id, and nothing when it is missing', () => {
    const layouts = [
      { id: 'workspace-check-answers', universalIdentifier: CHECK_QUEUE_PAGE_LAYOUT_ID },
      { id: 'workspace-upload', universalIdentifier: UPLOAD_PAGE_LAYOUT_ID },
    ];
    assert.equal(pageLayoutIdOf(layouts, UPLOAD_PAGE_LAYOUT_ID), 'workspace-upload');
    assert.equal(pageLayoutIdOf(layouts.slice(0, 1), UPLOAD_PAGE_LAYOUT_ID), undefined);
    assert.equal(pageLayoutIdOf([], UPLOAD_PAGE_LAYOUT_ID), undefined);
  });
});

// The screen can't render under node --test (no JSX), so these read its source.
const code = readFileSync(new URL('../../components/check-queue.front-component.tsx', import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, '');
const css = readFileSync(new URL('../../components/upload-widget.css', import.meta.url), 'utf8');
const layout = readFileSync(new URL('../../page-layouts/check-answers.page-layout.ts', import.meta.url), 'utf8');
const opener = readFileSync(new URL('../../components/open-upload-page.ts', import.meta.url), 'utf8');

describe('the Check answers page', () => {
  it('is the page the sidebar opens, drawing this screen', () => {
    assert.match(code, /universalIdentifier: CHECK_QUEUE_FRONT_COMPONENT_ID,/);
    assert.match(layout, /universalIdentifier: CHECK_QUEUE_PAGE_LAYOUT_ID,/);
    assert.match(layout, /frontComponentUniversalIdentifier: CHECK_QUEUE_FRONT_COMPONENT_ID,/);
    assert.notEqual(CHECK_QUEUE_FRONT_COMPONENT_ID, CHECK_QUEUE_PAGE_LAYOUT_ID);
  });

  it('reads the queue through the loader the tests drive, with the app’s server client', () => {
    assert.match(code, /import { loadQueue, type Queue } from '\.\.\/check-queue\/load-queue';/);
    assert.match(code, /return loadQueue\(\(request\) => client\.query\(request as never\)\);/);
    assert.match(code, /const loaded = await readQueue\(\);/);
    assert.doesNotMatch(code, /extractedFacts|readAll/);
  });

  it('has one filled button at a time: Check N documents when something waits, Upload a document when nothing does', () => {
    assert.equal(code.match(/variant="solid"/g)?.length, 2);
    assert.match(code, /{load === 'loaded' && rows\.length > 0 && \(\s*<div style={style\(\)\.headActions}>\s*<Button variant="solid" color="accent" onClick={\(\) => checkDocuments\(\)}>\s*{checkButtonWords\(rows\.length\)}/);
  });

  it('opens a row on the check screen, which reads the queue again itself, and tells it where to come back', () => {
    assert.match(code, /<Button variant="ghost" fullWidth style={style\(\)\.rowButton} onClick={\(\) => checkDocuments\(row\.id\)}>/);
    assert.match(code, /\.\.\.originParams\(originOf\('check-answers', pathname\)\),\s*\[QUEUE_PARAM\]: TO_CHECK_QUEUE,/);
    // the address never carries the documents, so a long queue still reloads
    assert.doesNotMatch(code, /ids\.join|reviewDocumentIds/);
  });

  it('draws every state: loading, failed with Try again in place, not all counted, empty and full', () => {
    assert.match(code, /aria-busy={loading}/);
    assert.match(code, /{loading && \(\s*<div aria-hidden style={style\(\)\.stack}>/);
    assert.match(code, /{load === 'failed' && \(\s*<div role="alert" style={style\(\)\.problem}>/);
    assert.match(code, /<Button variant="outline" onClick={\(\) => void fetchQueue\(\)}>\s*Try again/);
    assert.match(code, /{load === 'loaded' && !queue\.complete && \(/);
    assert.match(code, /{load === 'loaded' && rows\.length === 0 && \(/);
    assert.match(code, /Nothing to check/);
  });

  it('offers Upload a document when nothing waits, opening the Upload page by its id in this workspace', () => {
    const empty = code.slice(code.indexOf("{load === 'loaded' && rows.length === 0 && ("), code.lastIndexOf("{load === 'loaded' && rows.length > 0 && ("));
    assert.ok(empty.length > 0);
    assert.match(empty, /Nothing to check[\s\S]*<Button variant="solid" color="accent" onClick={\(\) => void openUploadPage\(\)}>\s*Upload a document\s*<\/Button>/);
    assert.match(code, /import { openUploadPage } from '\.\/open-upload-page';/);
    assert.match(opener, /getPageLayouts: { __args: { pageLayoutType: 'STANDALONE_PAGE' }, id: true, universalIdentifier: true }/);
    assert.match(opener, /const pageLayoutId = pageLayoutIdOf\(result\.getPageLayouts \?\? \[\], UPLOAD_PAGE_LAYOUT_ID\);/);
    assert.match(opener, /if \(pageLayoutId\) return await navigate\(AppPath\.PageLayoutPage, { pageLayoutId }\);/);
    assert.match(opener, /return navigate\(AppPath\.Index\);\s*};\s*$/);
    assert.match(code, /<table aria-label="Documents to check"/);
    for (const header of ['File', 'Document', 'Client', 'Status']) assert.match(code, new RegExp(`<th scope="col"[^>]*>\\s*${header}\\s*</th>`));
  });

  it('is built from the Upload table’s own pieces, its status mark and file words', () => {
    assert.match(code, /import { FileWords, StatusMark, uploadStyle as style } from '\.\/upload-table';/);
    assert.match(code, /<StatusMark group={row\.group} \/>\s*<Text color="primary" style={style\(\)\.wrapping}>\s*{row\.statusWords}/);
    assert.match(code, /<KitTheme>/);
  });

  it('on a phone each row is the file, then whose and the status, with no empty tick column', () => {
    assert.match(code, /<div data-upload-table data-no-select style={style\(\)\.tableFrame}>/);
    const narrow = css.slice(css.indexOf('@container (max-width: 639px)'));
    assert.match(narrow, /\[data-upload-table\]\[data-no-select\] tr\[data-upload-row\] {\s*grid-template-columns: minmax\(0, 1fr\) auto;\s*grid-template-areas:\s*'file file'\s*'client status';/);
  });
});
