import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { BLANK_LINE_SENTENCE } from '../../extract/check-facts.ts';
import { OFF_LIST_BLANK_HOLD } from '../../extract/t1-rows.ts';
import { FIELD_BLANK_SENTENCE } from '../../review/plain-blank.ts';

import {
  checkButtonWords,
  checkPile,
  GROUP_ORDER,
  GROUP_WORDS,
  groupCounts,
  keepPlaces,
  listNotice,
  matchesSearch,
  mergeLoadedRows,
  pickedFiles,
  rankRows,
  readAgainIds,
  removableIds,
  rowAction,
  rowDetail,
  rowStatus,
  rowTitle,
  shownTabs,
  tabNote,
  toCheckCountsByDocument,
  type UploadGroup,
  type UploadRow,
  WAITING_FOR_TURN,
  waitsForFamilyPick,
} from '../upload-widget-model.ts';

const madeUpFile = (name: string) => new File(['made-up'], name, { type: 'application/pdf' });

describe('pickedFiles', () => {
  it('returns the files Twenty put on the change event target', () => {
    const files = [madeUpFile('a.pdf'), madeUpFile('b.pdf')];
    assert.deepEqual(pickedFiles({ target: { files } }), files);
  });

  it('reads an array-like list, the way a browser FileList is shaped', () => {
    const first = madeUpFile('a.pdf');
    assert.deepEqual(pickedFiles({ target: { files: { length: 1, 0: first } } }), [first]);
  });

  // The copy of a drop event Twenty forwards: no dataTransfer, and a target with no files.
  it('gives no files, and never throws, for an event that carries none', () => {
    assert.deepEqual(pickedFiles({}), []);
    assert.deepEqual(pickedFiles({ target: null }), []);
    assert.deepEqual(pickedFiles({ target: {} }), []);
    assert.deepEqual(pickedFiles({ target: { files: null } }), []);
  });
});

describe('listNotice', () => {
  it('says "no documents yet" only when the list loaded and is empty', () => {
    assert.equal(listNotice('loaded', 0), 'empty');
    assert.equal(listNotice('loaded', 4), 'none');
    assert.equal(listNotice('loading', 0), 'none');
  });

  it('says the load failed, whatever rows are on screen', () => {
    assert.equal(listNotice('failed', 0), 'load-failed');
    assert.equal(listNotice('failed', 2), 'load-failed');
  });
});

describe('mergeLoadedRows', () => {
  it('keeps a row added while the list was failing, after the loaded rows', () => {
    const loaded = [{ id: 'doc-a' }, { id: 'doc-b' }];
    const current = [{ id: 'local-row-0' }, { id: 'doc-b' }];
    assert.deepEqual(mergeLoadedRows(loaded, current), [
      { id: 'doc-a' },
      { id: 'doc-b' },
      { id: 'local-row-0' },
    ]);
  });
});

// The widget can't render under node --test (no JSX), so these read its source.
// with the table pieces it shares with Check answers
const source = ['upload-widget.front-component.tsx', 'upload-table.tsx']
  .map((file) => readFileSync(new URL(`../../components/${file}`, import.meta.url), 'utf8'))
  .join('\n');
const code = source.replace(/^\s*\/\/.*$/gm, '');
const themeCode = readFileSync(new URL('../../components/wealflow-theme.ts', import.meta.url), 'utf8');

describe('the Upload page', () => {
  it('draws this widget, on a page of its own the sidebar opens', () => {
    const layout = readFileSync(new URL('../../page-layouts/upload.page-layout.ts', import.meta.url), 'utf8');
    assert.match(code, /export const UPLOAD_WIDGET_FRONT_COMPONENT_UNIVERSAL_IDENTIFIER = UPLOAD_WIDGET_FRONT_COMPONENT_ID;/);
    assert.match(code, /universalIdentifier: UPLOAD_WIDGET_FRONT_COMPONENT_UNIVERSAL_IDENTIFIER,/);
    assert.match(layout, /frontComponentUniversalIdentifier: UPLOAD_WIDGET_FRONT_COMPONENT_ID,/);
    assert.match(layout, /type: PageLayoutType\.STANDALONE_PAGE,/);
  });

  it('keeps the id it always had, so the dashboards that hold it still draw it', () => {
    const ids = readFileSync(new URL('../upload-ids.ts', import.meta.url), 'utf8');
    assert.match(ids, /export const UPLOAD_WIDGET_FRONT_COMPONENT_ID = 'a1b2c3d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d';/);
  });
});

describe('upload widget markup (#814)', () => {
  it('never asks Twenty for a drop or dragover event, so the file inputs can take the drop', () => {
    assert.doesNotMatch(code, /onDrop\b/);
    assert.doesNotMatch(code, /onDragOver\b/);
    assert.doesNotMatch(code, /dataTransfer/);
  });

  it('reads files only through pickedFiles: the drop bar’s input, and a refused row’s new copy', () => {
    assert.equal(code.match(/type="file"/g)?.length, 2);
    assert.match(code, /<input\s+type="file"\s+multiple\s+style={styles\.fileInput}\s+onChange={handleFileSelect}/);
    assert.match(code, /const files = pickedFiles\(event\);\s*await addFiles\(files\);/);
    assert.match(code, /<input type="file" style={styles\.fileInput} aria-label={`Upload a new copy of \${row\.name}`} onChange={\(event\) => void uploadNewCopy\(row, event\)} \/>/);
    assert.equal(code.match(/\.files\b/g), null);
  });

  it('keeps the file input over the whole drop bar, which is what makes a drop land on it', () => {
    assert.match(code, /fileInput: {\s*position: 'absolute',\s*inset: 0,\s*opacity: 0,/);
    // the drawn Choose files button under it never takes the click or the focus
    assert.match(code, /color={noRows \? 'accent' : 'neutral'} tabIndex={-1} aria-hidden style={style\(\)\.drawnOnly}>\s*Choose files/);
    assert.match(code, /drawnOnly: { pointerEvents: 'none' }/);
  });

  it('names the page Upload, never the sidebar entry, whose name is not settled', () => {
    assert.match(code, /<Heading level=\{1\} size="lg" id="upload-title">\s*Upload\s*<\/Heading>/);
    assert.doesNotMatch(code, /Dashboards/);
  });
});

const row = (fields: Partial<UploadRow>): UploadRow => ({ id: 'doc-a', name: 'made-up scan.pdf', status: 'uploaded', ...fields });

describe('a row says what the file is and whose it is', () => {
  it('uses the document title first', () => {
    assert.equal(rowTitle(row({ title: 'T1 2024', documentFamily: 'NOA', year: 2023 })), 'T1 2024');
  });

  it('falls back to the family title words and the tax year, then the upload name', () => {
    assert.equal(rowTitle(row({ title: null, documentFamily: 'NOA', year: 2023 })), 'Notice of assessment 2023');
    assert.equal(rowTitle(row({ title: '  ', documentFamily: 'T1', year: null })), 'T1');
    assert.equal(rowTitle(row({ documentFamily: 'UNKNOWN', classifierLabel: 'bank.chequing_statement', familyReason: 'NOT_SUPPORTED' })), 'Chequing statement');
    // the sorter's label is only a guess when it wasn't sure: never a title (#1076)
    assert.equal(rowTitle(row({ documentFamily: 'UNKNOWN', classifierLabel: 'bank.chequing_statement', familyReason: 'UNSURE' })), 'made-up scan.pdf');
    assert.equal(rowTitle(row({ documentFamily: 'UNKNOWN', year: 2024 })), 'made-up scan.pdf');
    assert.equal(rowTitle(row({})), 'made-up scan.pdf');
  });

  it('says nothing under the file name on a row that is fine', () => {
    assert.equal(rowDetail(row({ title: 'T1 2024', personName: 'Ada Example', documentStatus: 'READY' })), '');
    assert.equal(rowDetail(row({ title: 'T2 2024', companyName: 'Made Up Ltd', documentStatus: 'PROCESSING' })), '');
  });

  it('says what went wrong under the file name, on a row that needs the person', () => {
    const picking = row({ documentStatus: 'PROCESSING', pagesReadAt: 'synthetic-time', documentFamily: 'UNKNOWN', familyReason: 'MIXED', familyNote: 'made-up note' });
    assert.equal(rowDetail(picking), 'Which kind of document is this?');
    assert.equal(rowDetail(row({ documentStatus: 'FAILED' })), 'The file may be damaged or locked');
    assert.equal(rowDetail(row({ documentStatus: 'FAILED', failureReason: 'made-up failure' })), 'made-up failure');
    // a file the stored-file check refused says why, as main's row did
    assert.equal(rowDetail(row({ documentStatus: 'REJECTED', failureReason: 'made-up refusal' })), 'made-up refusal');
    assert.equal(rowDetail(row({ documentStatus: 'REJECTED' })), 'This file type can’t be read');
    assert.equal(rowDetail({ ...picking, familyReason: 'SIN_SHOWN' }), 'made-up note');
    assert.equal(rowDetail(row({ status: 'failed', error: 'made-up upload error' })), 'made-up upload error');
  });
});

describe('each row sits under one status tab, with its own words', () => {
  const reading = row({ documentStatus: 'PROCESSING', pageCount: 9, pagesRead: 7 });
  const readFor = (fields: Partial<UploadRow>) => row({ documentStatus: 'READY', personName: 'Ada Example', ...fields });

  it('is To check with the count of lines still to check, as the design words it, then Filed', () => {
    assert.deepEqual(rowStatus(readFor({}), 2), { words: 'To check · 2 lines', group: 'toCheck' });
    assert.deepEqual(rowStatus(readFor({ personName: null, companyName: 'Made Up Ltd' }), 1), { words: 'To check · 1 line', group: 'toCheck' });
    assert.deepEqual(rowStatus(readFor({}), 0), { words: 'Filed', group: 'filed' });
    // not counted: never called Filed, and no number made up
    assert.deepEqual(rowStatus(readFor({}), null), { words: 'To check', group: 'toCheck' });
    assert.deepEqual(rowStatus(readFor({}), undefined), { words: 'To check', group: 'toCheck' });
  });

  it('needs a client first, on a read document with no client, whatever is left to check', () => {
    for (const toCheck of [0, 3, null]) {
      assert.deepEqual(rowStatus(row({ documentStatus: 'READY' }), toCheck), { words: 'Needs a client', group: 'needsClient' });
      assert.deepEqual(rowStatus(row({ documentStatus: 'READY', personName: ' ', companyName: '' }), toCheck), { words: 'Needs a client', group: 'needsClient' });
    }
    // only a read document asks: one still reading has no client yet either
    assert.equal(rowStatus(reading, undefined).group, 'reading');
  });

  it('says which page it is reading; the waits are Waiting', () => {
    assert.deepEqual(rowStatus(reading, undefined), { words: 'Reading page 8 of 9', group: 'reading' });
    assert.equal(rowStatus(row({ documentStatus: 'PROCESSING', pageCount: 4 }), undefined).words, 'Reading page 1 of 4');
    // every page read but the answers not started: the last page, never past it
    assert.equal(rowStatus(row({ documentStatus: 'PROCESSING', pageCount: 4, pagesRead: 4 }), undefined).words, 'Reading page 4 of 4');
    assert.deepEqual(rowStatus(row({ documentStatus: 'PROCESSING' }), undefined), { words: 'Reading…', group: 'reading' });
    assert.deepEqual(rowStatus(row({ status: 'uploading' }), undefined), { words: 'Uploading…', group: 'reading' });
    assert.deepEqual(rowStatus(row({ documentStatus: 'WAITING_FOR_BUDGET' }), undefined), { words: 'Waiting for budget', group: 'waiting' });
    assert.deepEqual(rowStatus(row({ documentStatus: 'PENDING' }), undefined), { words: 'Waiting to read…', group: 'waiting' });
  });

  it('puts every stop under Couldn’t file', () => {
    assert.deepEqual(rowStatus(row({ documentStatus: 'FAILED' }), undefined), { words: 'Couldn’t read', group: 'stopped' });
    assert.deepEqual(rowStatus(row({ documentStatus: 'REJECTED' }), undefined), { words: 'File not accepted', group: 'stopped' });
    assert.deepEqual(rowStatus(row({ status: 'failed' }), undefined), { words: 'Couldn’t upload', group: 'stopped' });
  });

  it('draws each status as a mark and its words, the mark’s colour only from the theme’s mark and status slots', () => {
    assert.match(code, /<StatusMark group={row\.group} \/>\s*<Text color="primary" style={style\(\)\.wrapping}>\s*{row\.statusWords}/);
    // a long name or client wraps; nothing in a row is cut off with an ellipsis
    assert.doesNotMatch(code, /textOverflow: 'ellipsis'/);
    assert.match(code, /const tone = mark\[status\[STATUS_SLOTS\[group\]\]\];/);
    assert.match(code, /background: outlined \? 'transparent' : tone, borderColor: tone/);
    assert.match(code, /const OUTLINED: readonly UploadGroup\[\] = \['needsClient', 'pickType', 'waiting'\];/);
    assert.doesNotMatch(code, /StatusPill|PillTone/);
  });
});

describe('the status tabs', () => {
  it('count the rows under each status, in Needs you first order', () => {
    const counts = groupCounts(['filed', 'toCheck', 'filed', 'reading', 'needsClient']);
    assert.deepEqual(counts, { needsClient: 1, pickType: 0, stopped: 0, toCheck: 1, reading: 1, waiting: 0, filed: 2 });
    assert.deepEqual(GROUP_ORDER, ['needsClient', 'pickType', 'stopped', 'toCheck', 'reading', 'waiting', 'filed']);
    assert.deepEqual(
      GROUP_ORDER.map((group) => GROUP_WORDS[group]),
      ['Needs a client', 'Pick a type', 'Couldn’t file', 'To check', 'Reading', 'Waiting', 'Filed'],
    );
  });

  it('hide a status with nothing in it, but never the one the person is on', () => {
    const counts = groupCounts(['filed', 'toCheck']);
    assert.deepEqual(shownTabs(counts, null), ['toCheck', 'filed']);
    assert.deepEqual(shownTabs(counts, 'stopped'), ['stopped', 'toCheck', 'filed']);
  });

  it('say Still reading N under the tabs only while files read or wait', () => {
    assert.equal(tabNote(groupCounts(['reading', 'waiting', 'reading', 'filed'])), 'Still reading 3.');
    assert.equal(tabNote(groupCounts(['filed', 'toCheck', 'needsClient'])), '');
  });

  it('are Twenty’s own tab buttons in one wrapping group, All first, each with its count and mark', () => {
    assert.match(code, /import { TabButton } from 'twenty-ui\/components\/navigation';/);
    assert.match(code, /<div data-upload-tabs role="group" aria-label="Show files by status" style={style\(\)\.tabs}>/);
    assert.match(code, /tabs: { display: 'flex', flexWrap: 'wrap',/);
    assert.match(code, /<TabButton active={tab === null} aria-pressed={tab === null} badge={<span style={style\(\)\.tabCount}>{rows\.length}<\/span>}/);
    // a screen reader hears which tab is on, not only sees it
    assert.match(code, /active={tab === group}\s*aria-pressed={tab === group}\s*startIcon={<StatusMark group={group} \/>}\s*badge={<span style={style\(\)\.tabCount}>{counts\[group\]}<\/span>}/);
    assert.match(code, /{note !== '' && \(/);
  });
});

describe('the rows keep their place', () => {
  const ranked = (group: UploadGroup, id: string, fields: Partial<UploadRow> = {}) => ({ ...row({ id, ...fields }), group });

  it('Needs you first puts what waits on the person on top, and keeps arrival order within a status', () => {
    const rows = [ranked('filed', 'a'), ranked('toCheck', 'b'), ranked('needsClient', 'c'), ranked('toCheck', 'd'), ranked('stopped', 'e')];
    assert.deepEqual(rankRows(rows, 'needs').map((one) => one.id), ['c', 'e', 'b', 'd', 'a']);
  });

  it('sorts by file name, or by client with the rows that have none last', () => {
    const rows = [ranked('filed', 'a', { name: 'b.pdf', personName: 'Zed Example' }), ranked('needsClient', 'b', { name: 'a.pdf' }), ranked('filed', 'c', { name: 'c.pdf', companyName: 'Made Up Ltd' })];
    assert.deepEqual(rankRows(rows, 'file').map((one) => one.id), ['b', 'a', 'c']);
    assert.deepEqual(rankRows(rows, 'client').map((one) => one.id), ['c', 'a', 'b']);
  });

  it('never moves a placed row when its status changes; new rows join at the end; a row that leaves keeps its slot', () => {
    const first = keepPlaces([], ['c', 'b', 'a']);
    assert.deepEqual(first, ['c', 'b', 'a']);
    // b finished and would now rank last, and d came in: nothing placed moves
    assert.deepEqual(keepPlaces(first, ['c', 'a', 'd', 'b']), ['c', 'b', 'a', 'd']);
  });

  it('places the rows again only on the person’s own change of tab, sort or search', () => {
    assert.match(code, /places\.current = keepPlaces\(places\.current, ranked\.map\(placeOf\)\);/);
    assert.equal(code.match(/places\.current = \[\];/g)?.length, 1);
    assert.equal(code.match(/placeAgain\(\);/g)?.length, 5);
  });

  it('gives a new upload its first place when the server names it', () => {
    assert.match(code, /if \(firstId !== undefined && firstId !== row\.id\) placeIds\.current\.set\(row\.id, firstId\);/);
  });

  it('finds a row by its file name, its document or its client', () => {
    const one = row({ name: 'made-up-2024.pdf', title: 'T1 2024', personName: 'Ada Example' });
    for (const query of ['MADE-UP', 't1 2024', 'ada', '  ', '']) assert.equal(matchesSearch(one, query), true, query);
    assert.equal(matchesSearch(one, 'Zed'), false);
  });
});

describe('only a row that needs the person gets a fix of its own', () => {
  it('offers Pick a client, Try again, Read again, Upload a new copy or Pick type, and nothing on any other row', () => {
    assert.deepEqual(rowAction(row({ documentStatus: 'READY' })), { kind: 'pick-client', words: 'Pick a client' });
    assert.deepEqual(rowAction(row({ status: 'failed' })), { kind: 'retry-upload', words: 'Try again' });
    assert.deepEqual(rowAction(row({ documentStatus: 'FAILED' })), { kind: 'read-again', words: 'Read again' });
    assert.equal(rowAction(row({ documentStatus: 'FAILED', pagesReadAt: 'synthetic-time' })), null);
    assert.deepEqual(rowAction(row({ documentStatus: 'REJECTED' })), { kind: 'new-copy', words: 'Upload a new copy' });
    const picking = row({ documentStatus: 'PROCESSING', pagesReadAt: 'synthetic-time', documentFamily: 'UNKNOWN', familyReason: 'UNSURE' });
    assert.deepEqual(rowAction(picking), { kind: 'pick-type', words: 'Pick type' });
    // a sort that couldn't run gets the same next step: the person picks its kind
    assert.deepEqual(rowAction({ ...picking, familyReason: 'FAILED' }), { kind: 'pick-type', words: 'Pick type' });
    for (const quiet of [row({ documentStatus: 'READY', personName: 'Ada Example' }), row({ documentStatus: 'PROCESSING' }), row({ status: 'uploading' })]) {
      assert.equal(rowAction(quiet), null);
    }
  });

  it('picks a client on the check screen, which asks whose it is first; the rest as before', () => {
    assert.match(code, /const fixRow = \(row: FileRow\) => \(rowAction\(row\)\?\.kind === 'pick-client' \? reviewDocuments\(\[row\.id\]\) : runAction\(row\)\);/);
    assert.match(code, /onClick={\(\) => fixRow\(row\)}>/);
  });

  it('sends a new copy up as a new document and takes the refused row off this list', () => {
    assert.match(code, /const files = pickedFiles\(event\);\s*event\.target\.value = '';\s*if \(files\.length === 0\) return;\s*removeRows\(\[row\.id\]\);\s*await addFiles\(files\);/);
  });

  it('sends Pick type to Documents to sort, found by the name its view file gives it', () => {
    assert.match(code, /case 'pick-type':\s*return void openDocumentsToSort\(\);/);
    const viewSource = readFileSync(new URL('../../views/documents-to-sort.view.ts', import.meta.url), 'utf8');
    assert.match(viewSource, /name: 'Documents to sort',/);
    assert.match(source, /DOCUMENTS_TO_SORT_VIEW_NAME = 'Documents to sort';/);
    assert.match(code, /find\(\(view\) => view\.name === DOCUMENTS_TO_SORT_VIEW_NAME\)/);
  });
});

describe('a selection', () => {
  it('takes only rows that finished uploading, and Select all takes only the rows shown', () => {
    assert.deepEqual(removableIds([row({ id: 'doc-a' }), row({ id: 'doc-b', status: 'uploading' }), row({ id: 'doc-c', status: 'failed' })]), ['doc-a', 'doc-c']);
    assert.match(code, /const selectable = removableIds\(shownRows\);/);
    assert.match(code, /const toggleAll = \(checked: boolean\) => setSelected\(checked \? new Set\(selectable\) : new Set\(\)\);/);
    assert.match(code, /{row\.status !== 'uploading' && \(\s*<label style={style\(\)\.checkTarget}>\s*<Checkbox aria-label={`Select \${row\.name}`}/);
  });

  it('reads again only the selected rows that can be read again', () => {
    assert.deepEqual(readAgainIds([row({ id: 'doc-a', documentStatus: 'FAILED' }), row({ id: 'doc-b', documentStatus: 'READY' }), row({ id: 'doc-c', documentStatus: 'FAILED', pagesReadAt: 'synthetic-time' })]), ['doc-a']);
    assert.match(code, /{toReadAgain\.length > 0 && \(/);
    assert.match(code, /for \(const row of shownRows\) if \(toReadAgain\.includes\(row\.id\)\) void handleReadAgain\(row\);/);
  });

  it('is taken off this list only, with Undo that puts the rows back', () => {
    assert.match(code, /onClick={\(\) => takeOffList\(selectedShown\)}>\s*Remove from list/);
    assert.match(code, /<div role="status" style={style\(\)\.removedLine}>/);
    assert.match(code, /onClick={undoRemove}>\s*Undo/);
    assert.match(code, /if \(row\.status === 'uploaded'\) batchIds\.current\.add\(row\.id\);/);
    // nothing on the server is deleted from this page
    assert.doesNotMatch(code, /deleteExtractedDocument|destroyExtractedDocument/);
  });

  it('has its actions in one bar, shown only while something is selected', () => {
    assert.match(code, /{selectedShown\.length > 0 && \(\s*<div role="region" aria-label="Selected files" style={style\(\)\.bulk}>/);
    assert.equal(code.match(/>\s*Remove from list\s*</g)?.length, 1);
    assert.doesNotMatch(code, /type="checkbox"|File all on one client|Keep both|Enter password/);
  });
});

describe('every state of the page', () => {
  it('loading: drawn as the page will be, so nothing moves when the list comes', () => {
    assert.match(code, /const firstLoad = existingLoad === 'loading' && noRows;/);
    assert.match(code, /{firstLoad && \(\s*<div aria-hidden style={style\(\)\.stack}>/);
    assert.equal(code.match(/<Skeleton /g)?.length, 5);
  });

  it('error: says what happened in place, with Try again, and keeps the upload working once rows are on screen', () => {
    assert.match(code, /{notice === 'load-failed' && rows\.length === 0 \? \(\s*<div role="alert" style={style\(\)\.problem}>/);
    assert.match(code, /Couldn’t load your uploads/);
    assert.equal(code.match(/onClick={\(\) => void fetchExistingDocuments\(\)}>\s*Try again/g)?.length, 3);
    assert.match(code, /{notice === 'load-failed' && rows\.length > 0 && \(\s*<div role="alert">/);
    assert.match(code, /catch \(error\) {[^}]*setExistingLoad\('failed'\);/);
  });

  it('empty: the big drop bar, its Choose files the one filled button', () => {
    assert.match(code, /style={noRows \? style\(\)\.dropBig : style\(\)\.dropBar}/);
    assert.match(code, /Drop a season’s worth of PDFs here/);
  });

  it('no match: says so, with a way back to every file', () => {
    assert.match(code, /{rows\.length > 0 && shownRows\.length === 0 && \(/);
    assert.match(code, /<Button variant="outline" onClick={showAll}>\s*Show all files/);
  });

  it('is a real table: a header row, one row per upload, the next step last', () => {
    assert.match(code, /<table aria-label="Uploaded files"/);
    for (const header of ['File', 'Document', 'Client', 'Status']) assert.match(code, new RegExp(`<th scope="col"[^>]*>\\s*${header}\\s*</th>`));
    assert.match(code, /<VisuallyHidden>Next step<\/VisuallyHidden>/);
    assert.match(code, /<Button variant="ghost" fullWidth style={style\(\)\.rowButton} onClick={\(\) => reviewDocuments\(uploadedIds, row\.id\)}>/);
  });
});

describe('one filled button in the page head: Check N documents', () => {
  it('counts every undecided value as Clients does, held or not, never a blank line, and 0 for one with none', () => {
    // a hold reason rides along to show it plays no part in the count
    const pending = [
      { extractedDocumentId: 'doc-a', holdReason: 'made-up reason', extractionState: 'read' },
      { extractedDocumentId: 'doc-a', holdReason: 'made-up reason', extractionState: null },
      { extractedDocumentId: 'doc-a', holdReason: null, extractionState: 'blank' },
      // nothing held, two values waiting for Approve all: still to check
      { extractedDocumentId: 'doc-e', holdReason: null, extractionState: 'read' },
      { extractedDocumentId: 'doc-e', holdReason: null },
      { extractedDocumentId: 'doc-c', holdReason: 'made-up reason', extractionState: 'read' },
      { extractedDocumentId: null, holdReason: 'made-up reason', extractionState: 'read' },
    ];
    const counts = toCheckCountsByDocument(['doc-a', 'doc-b', 'doc-e'], pending);
    assert.deepEqual(counts, { 'doc-a': 2, 'doc-b': 0, 'doc-e': 2 });
    assert.deepEqual(rowStatus(row({ id: 'doc-e', documentStatus: 'READY', personName: 'Ada Example' }), counts['doc-e']), { words: 'To check · 2 lines', group: 'toCheck' });
  });

  it('says how many documents it opens', () => {
    assert.equal(checkButtonWords(24), 'Check 24 documents');
    assert.equal(checkButtonWords(1), 'Check 1 document');
    assert.equal(checkButtonWords(0), 'Nothing to check');
    assert.equal(checkButtonWords(0, false), 'Check documents');
  });

  it('counts only the documents whose lines were counted, and none when the count failed', () => {
    const shown = [{ id: 'a', group: 'toCheck' }, { id: 'b', group: 'toCheck' }, { id: 'c', group: 'needsClient' }, { id: 'd', group: 'filed' }] as const;
    assert.deepEqual(checkPile(shown, { a: 3 }), ['a']);
    assert.deepEqual(checkPile(shown, null), []);
    assert.deepEqual(checkPile(shown, { a: 3, b: 1, c: 2 }), ['a', 'b']);
  });

  it('says in one place when the count failed, with Try again, and the button says why it waits', () => {
    assert.match(code, /const countFailed = toCheckCounts === null && counts\.toCheck > 0;/);
    assert.match(code, /{countFailed && notice !== 'load-failed' && \(\s*<div role="alert" id="upload-count-problem">/);
    assert.match(code, /title="Couldn’t count the answers to check"/);
    assert.match(code, /aria-describedby={countFailed \? 'upload-count-problem' : undefined}/);
    assert.match(code, /{checkButtonWords\(pile\.length, !countFailed\)}/);
  });

  it('opens the documents under To check, and is the one filled button once there are rows', () => {
    assert.match(code, /const pile = checkPile\(rankRows\(statusRows, 'needs'\), toCheckCounts\);/);
    assert.match(code, /{rows\.length > 0 && \(\s*<Button\s*variant="solid"\s*color="accent"\s*disabled={pile\.length === 0}[^>]*onClick={\(\) => reviewDocuments\(pile\)}\s*>/);
    // the empty page's drawn Choose files is the only other filled button, and only when there are no rows
    assert.equal(code.match(/variant="solid"/g)?.length, 1);
    assert.equal(code.match(/variant={noRows \? 'solid' : 'outline'}/g)?.length, 1);
    // the same values Clients counts: PENDING, not a blank line, nothing about holds
    assert.match(code, /{ status: { eq: 'PENDING' } }, NOT_A_BLANK_LINE\] } }/);
    // assert.doesNotMatch(code, /holdReason/);
    // #1230: the reason is read only to tell a blank that asks a check from a plain one
    assert.match(code, /edges: \{ node: \{ extractedDocumentId: true, extractionState: true, holdReason: true \} \}/);
  });

  it('counts a blank whose reason asks a check, as Check answers shows it; never a plain or proven blank (#1230)', () => {
    const pending = [
      { extractedDocumentId: 'doc-a', extractionState: 'blank', holdReason: OFF_LIST_BLANK_HOLD },
      { extractedDocumentId: 'doc-b', extractionState: 'blank', holdReason: BLANK_LINE_SENTENCE },
      { extractedDocumentId: 'doc-b', extractionState: 'blank', holdReason: FIELD_BLANK_SENTENCE },
      { extractedDocumentId: 'doc-b', extractionState: 'blank', holdReason: null },
    ];
    assert.deepEqual(toCheckCountsByDocument(['doc-a', 'doc-b'], pending), { 'doc-a': 1, 'doc-b': 0 });
  });
});

describe('a document held for a pick is not drawn as a failure (#927)', () => {
  const held = { status: 'uploaded', documentStatus: 'PROCESSING', pagesReadAt: 'synthetic-time', documentFamily: 'UNKNOWN' };

  it('waits for a pick on each reason a person can settle, and on no other', () => {
    for (const familyReason of ['UNSURE', 'MIXED', 'CHECKLIST', 'NOT_SUPPORTED']) {
      assert.equal(waitsForFamilyPick({ ...held, familyReason }), true, familyReason);
      const status = rowStatus(row({ ...held, familyReason }), undefined);
      assert.deepEqual(status, { words: 'Pick its type', group: 'pickType' });
      assert.notEqual(status.group, 'stopped', 'never under Couldn’t file');
    }
    for (const familyReason of ['SIN_SHOWN', 'WORDS_UNREADABLE', 'FAILED']) {
      assert.equal(waitsForFamilyPick({ ...held, familyReason }), false, familyReason);
      assert.deepEqual(rowStatus(row({ ...held, familyReason }), undefined), { words: 'Couldn’t sort', group: 'stopped' });
    }
    assert.equal(rowStatus(row({ ...held, familyReason: null }), undefined).words, 'Checking the type…');
    assert.equal(rowStatus(row({ ...held, documentFamily: 'T1', familyReason: null }), undefined).words, 'Reading the answers…');
    assert.equal(waitsForFamilyPick({ ...held, documentFamily: 'T1', familyReason: 'MIXED' }), false);
    assert.equal(waitsForFamilyPick({ ...held, pagesReadAt: null, familyReason: 'MIXED' }), false);
  });

  it('draws the pick in the needs tone, outlined like Needs a client, never the failure red', () => {
    assert.match(code, /pickType: 'pickType',/);
    assert.match(themeCode, /needsClient: 'warning', pickType: 'warning', stopped: 'danger'/);
    assert.equal(GROUP_WORDS.pickType, 'Pick a type');
  });
});

describe('a document waiting for its turn at the reader says so (#976)', () => {
  const reading = row({ documentStatus: 'PROCESSING', pageCount: 9, pagesRead: 7 });

  it('is waiting while the stamp is set, with pages already read or none, and reading again once it is emptied', () => {
    assert.deepEqual(rowStatus({ ...reading, waitingForReaderAt: 'synthetic-time' }, undefined), { words: WAITING_FOR_TURN, group: 'waiting' });
    assert.equal(rowStatus(row({ documentStatus: 'PROCESSING', waitingForReaderAt: 'synthetic-time' }), undefined).words, WAITING_FOR_TURN);
    assert.equal(rowStatus({ ...reading, waitingForReaderAt: null }, undefined).words, 'Reading page 8 of 9');
    assert.equal(WAITING_FOR_TURN, 'Waiting for its turn…');
  });

  it('never covers a failure or the step after reading', () => {
    assert.equal(rowStatus({ ...reading, documentStatus: 'FAILED', waitingForReaderAt: 'synthetic-time' }, undefined).words, 'Couldn’t read');
    const read = { ...reading, pagesReadAt: 'synthetic-time', documentFamily: 'T1', familyReason: null };
    assert.equal(rowStatus({ ...read, waitingForReaderAt: 'synthetic-time' }, undefined).words, 'Reading the answers…');
  });

  it('asks for the stamp with the list and carries it to the row', () => {
    assert.ok(source.match(/waitingForReaderAt/g)!.length >= 4);
  });
});
