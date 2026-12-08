import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { backWords, nextStepWords, PLACE_FAILED_WORDS, originOf, originParams, pageLayoutIdIn, placeInList, QUEUE_PARAM, queueBar, queueParam, readsQueueAgain, reviewOrigin, reviewQueue, TO_CHECK_QUEUE } from '../review-origin.ts';

const PAGE_ID = '0b1c2d3e-4f50-4a61-8b72-93a4b5c6d7e8';
const DASHBOARD_ID = '1c2d3e4f-5061-4b72-9c83-a4b5c6d7e8f9';

describe('where the check screen goes back to', () => {
  it('finds a page of its own in the address, and nothing elsewhere', () => {
    assert.equal(pageLayoutIdIn(`/page/${PAGE_ID}`), PAGE_ID);
    assert.equal(pageLayoutIdIn(`/page/${PAGE_ID}/`), PAGE_ID);
    assert.equal(pageLayoutIdIn(`/object/dashboard/${DASHBOARD_ID}`), null);
    assert.equal(pageLayoutIdIn('/page/not-an-id'), null);
    assert.equal(pageLayoutIdIn(undefined), null);
  });

  it('a dashboard comes first, then the page the screen sits on', () => {
    assert.deepEqual(originOf('upload', `/page/${PAGE_ID}`, DASHBOARD_ID), { kind: 'dashboard', dashboardId: DASHBOARD_ID });
    assert.deepEqual(originOf('upload', `/page/${PAGE_ID}`, null), { kind: 'page', page: 'upload', pageLayoutId: PAGE_ID });
    assert.deepEqual(originOf('check-answers', `/page/${PAGE_ID}`), { kind: 'page', page: 'check-answers', pageLayoutId: PAGE_ID });
    assert.equal(originOf('upload', '/objects/people'), null);
  });

  it('rides through the address and back unchanged, so Previous and Next keep it', () => {
    for (const origin of [originOf('upload', `/page/${PAGE_ID}`), originOf('check-answers', `/page/${PAGE_ID}`), originOf('upload', '', DASHBOARD_ID)]) {
      assert.deepEqual(reviewOrigin(new URLSearchParams(originParams(origin))), origin);
    }
    assert.deepEqual(originParams(null), {});
    assert.equal(reviewOrigin(new URLSearchParams('')), null);
  });

  it('an old dashboard link still goes back to its dashboard', () => {
    assert.deepEqual(reviewOrigin(new URLSearchParams(`uploadDashboardId=${DASHBOARD_ID}`)), { kind: 'dashboard', dashboardId: DASHBOARD_ID });
  });

  it('takes no page it does not know, nor an id that is not one', () => {
    assert.equal(reviewOrigin(new URLSearchParams(`reviewFrom=settings&reviewPageId=${PAGE_ID}`)), null);
    assert.equal(reviewOrigin(new URLSearchParams('reviewFrom=upload&reviewPageId=..%2Fsettings')), null);
    assert.equal(reviewOrigin(new URLSearchParams('reviewFrom=upload')), null);
  });

  it('names where it goes', () => {
    const upload = originOf('upload', `/page/${PAGE_ID}`);
    const checkAnswers = originOf('check-answers', `/page/${PAGE_ID}`);
    const dashboard = originOf('upload', '', DASHBOARD_ID);
    assert.ok(upload && checkAnswers && dashboard);
    assert.equal(backWords(upload), 'Back to uploads');
    assert.equal(backWords(dashboard), 'Back to uploads');
    assert.equal(backWords(checkAnswers), 'Back to Check answers');
    assert.equal(nextStepWords(upload), 'Upload the next document');
    assert.equal(nextStepWords(checkAnswers), 'See what’s left to check');
  });

  it('never gives the header link and the finished document’s button the same words', () => {
    for (const origin of [originOf('upload', `/page/${PAGE_ID}`), originOf('check-answers', `/page/${PAGE_ID}`), originOf('upload', '', DASHBOARD_ID)]) {
      assert.ok(origin);
      assert.notEqual(nextStepWords(origin), backWords(origin));
    }
  });
});

describe('the documents queued for Previous and Next', () => {
  const documentId = (index: number) => `2d3e4f50-6172-4c83-9d94-${index.toString(16).padStart(12, '0')}`;

  it('keeps every listed document in order, past the old 100, dropping repeats and anything not an id', () => {
    const ids = Array.from({ length: 120 }, (_, index) => documentId(index));
    const search = new URLSearchParams({ [QUEUE_PARAM]: [...ids, ids[3], 'not-an-id', ''].join(',') });
    assert.deepEqual(reviewQueue(search), ids);
    assert.deepEqual(reviewQueue(new URLSearchParams()), []);
  });

  it('the failure line says what to do, and claims no reason it can’t know', () => {
    assert.equal(PLACE_FAILED_WORDS, 'Couldn’t load your place in the list. Retry, or go back to Check answers.');
  });

  it('is the address both screens send', () => {
    assert.equal(QUEUE_PARAM, 'reviewDocumentIds');
  });

  it('Check answers’ word asks the check screen to read the queue again, and is never taken for a list', () => {
    const search = new URLSearchParams({ [QUEUE_PARAM]: TO_CHECK_QUEUE });
    assert.equal(readsQueueAgain(search), true);
    assert.deepEqual(reviewQueue(search), []);
    assert.equal(queueParam(search), TO_CHECK_QUEUE);
    assert.equal(readsQueueAgain(new URLSearchParams({ [QUEUE_PARAM]: documentId(1) })), false);
    assert.equal(readsQueueAgain(new URLSearchParams()), false);
  });

  it('Upload’s list goes on as it came, and each document finds its place in it', () => {
    const ids = [documentId(1), documentId(2), documentId(3)];
    const search = new URLSearchParams({ [QUEUE_PARAM]: [...ids, 'not-an-id'].join(',') });
    assert.equal(queueParam(search), ids.join(','));
    assert.deepEqual(placeInList(ids, ids[0]), { position: 1, total: 3, previousId: undefined, nextId: ids[1], complete: true });
    assert.deepEqual(placeInList(ids, ids[2]), { position: 3, total: 3, previousId: ids[1], nextId: undefined, complete: true });
    assert.equal(placeInList(ids, documentId(9)), null);
  });

  it('the queue bar: Upload’s place at once, never a blank first paint; one document shows no bar', () => {
    const ids = [documentId(1), documentId(2), documentId(3)];
    const upload = new URLSearchParams({ [QUEUE_PARAM]: ids.join(',') });
    assert.deepEqual(queueBar(upload, ids[1], null), { kind: 'place', place: { position: 2, total: 3, previousId: ids[0], nextId: ids[2], complete: true } });
    assert.deepEqual(queueBar(new URLSearchParams({ [QUEUE_PARAM]: ids[0] }), ids[0], null), { kind: 'none' });
    assert.deepEqual(queueBar(new URLSearchParams(), ids[0], null), { kind: 'none' });
  });

  it('the queue bar from Check answers: finding, then the place or the error, and finding again on the next document', () => {
    const search = new URLSearchParams({ [QUEUE_PARAM]: TO_CHECK_QUEUE });
    const place = { position: 4, total: 9, previousId: documentId(3), nextId: documentId(5), complete: true };
    assert.deepEqual(queueBar(search, documentId(4), null), { kind: 'loading' });
    assert.deepEqual(queueBar(search, documentId(4), { documentId: documentId(4), place }), { kind: 'place', place });
    assert.deepEqual(queueBar(search, documentId(4), { documentId: documentId(4), failed: true }), { kind: 'failed' });
    // the last document's answer never shows on the next one
    assert.deepEqual(queueBar(search, documentId(5), { documentId: documentId(4), place }), { kind: 'loading' });
    assert.deepEqual(queueBar(search, documentId(5), { documentId: documentId(4), failed: true }), { kind: 'loading' });
    assert.deepEqual(queueBar(search, documentId(9), { documentId: documentId(9), place: null }), { kind: 'none' });
  });
});

const read = (file: string) => readFileSync(new URL(`../../components/${file}`, import.meta.url), 'utf8');

describe('the screens carry it', () => {
  it('the check screen reads it, keeps it between documents and shows its back link', () => {
    const review = read('document-review.tsx');
    assert.match(review, /const origin = reviewOrigin\(search\);/);
    assert.match(review, /const queue = queueParam\(search\);/);
    assert.doesNotMatch(review, /\.slice\(0, 100\)|reviewDocumentIds|\.join\(','\)/);
    assert.match(review, /\.\.\.originParams\(origin\), \[QUEUE_PARAM\]: queue,/);
  });

  it('the check screen reads Check answers’ queue again itself, and shows Previous and Next from where the document sits', () => {
    const review = read('document-review.tsx');
    assert.match(review, /if \(!rereadQueue \|\| !documentId\) return undefined;/);
    assert.match(review, /loadReviewPlace\(\(request\) => client\.query\(request as never\), documentId\)/);
    assert.match(review, /\.then\(\(place\) => { if \(active\) setPlaceRead\({ documentId, place }\); }\)/);
    assert.match(review, /\.catch\(\(\) => { if \(active\) setPlaceRead\({ documentId, failed: true }\); }\);/);
    // read once per document opened, and on Retry: a client set while it is open does not move it
    assert.match(review, /}, \[documentId, rereadQueue, placeTries\]\);/);
    assert.match(review, /const bar = queueBar\(search, documentId, placeRead\);/);
    assert.match(review, /const retryPlace = \(\) => { setPlaceRead\(null\); setPlaceTries\(\(tries\) => tries \+ 1\); };/);
    assert.doesNotMatch(review, /setPlace\(null\)|setPlaceRead\(null\);\s*if/);
  });

  it('the queue bar keeps one height, and says what went wrong in place, with Retry', () => {
    const review = read('document-review.tsx');
    assert.match(review, /{bar\.kind !== 'none' && <nav aria-label="Document review queue" aria-busy={bar\.kind === 'loading'} style={styles\.queueBar}>/);
    assert.match(review, /queueBar: { [^}]*minHeight: 56, boxSizing: 'border-box' },/);
    assert.match(review, /<p role="alert" style={styles\.queueProblem}>{PLACE_FAILED_WORDS}<\/p>\s*<button type="button" style={styles\.button} onClick={retryPlace}>Retry<\/button>/);
    assert.match(review, /const noPrevious = bar\.kind !== 'place' \|\| !bar\.place\.previousId;/);
    assert.match(review, /disabled={noPrevious} onClick={\(\) => bar\.kind === 'place' && openDocument\(bar\.place\.previousId\)}>Previous document/);
    assert.match(review, /<p role="status" style={styles\.queueWords}>{bar\.kind === 'place' \? <><strong>Document {bar\.place\.position} of {bar\.place\.total}<\/strong>{!bar\.place\.complete && <> · {NOT_ALL_COUNTED_WORDS}<\/>}<\/> : PLACE_LOADING_WORDS}<\/p>/);
    assert.match(review, /const noNext = bar\.kind !== 'place' \|\| !bar\.place\.nextId;/);
    assert.match(review, /disabled={noNext} onClick={\(\) => bar\.kind === 'place' && openDocument\(bar\.place\.nextId\)}>Next document/);
    assert.match(review, /{origin !== null && <button type="button" style={styles\.button} onClick={\(\) => void openReviewOrigin\(origin\)}>{backWords\(origin\)}<\/button>}/);
    assert.equal(review.match(/origin={origin}/g)?.length, 2);
    assert.doesNotMatch(review, /uploadDashboardId/);
  });

  it('a finished document’s button goes back the same way', () => {
    for (const file of ['who-is-this-for.tsx', 'which-company.tsx']) {
      const box = read(file);
      assert.match(box, /{origin && \(\s*<Button[\s\S]{0,200}onClick={\(\) => void openReviewOrigin\(origin\)}\s*>\s*{nextStepWords\(origin\)}/, file);
      assert.doesNotMatch(box, /uploadDashboardId|objectNameSingular: 'dashboard'/, file);
    }
  });

  it('the Upload screen says it came from its dashboard or its page', () => {
    assert.match(read('upload-widget.front-component.tsx'), /\.\.\.originParams\(originOf\('upload', pathname, dashboardId\)\),/);
  });

  it('the way back opens a dashboard as a record and a page by its id', () => {
    const opener = read('open-review-origin.ts');
    assert.match(opener, /origin\.kind === 'dashboard'\s*\? navigate\(AppPath\.RecordShowPage, { objectNameSingular: 'dashboard', objectRecordId: origin\.dashboardId }\)\s*: navigate\(AppPath\.PageLayoutPage, { pageLayoutId: origin\.pageLayoutId }\);/);
  });
});
