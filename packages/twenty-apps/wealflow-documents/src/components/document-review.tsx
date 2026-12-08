import { isCompanyFamily } from '../company/company-families';
import { blankLinesWords, coverageSummary, linesNotReadWords, linesToCheck } from '../review/coverage-words';
import { WhichCompany } from './which-company';
import { WhoIsThisFor } from './who-is-this-for';
import { AUTO_ATTACH_FAMILIES } from '../auto-attach/attach-settings';
import { documentTitle, headerTitle, isReviewFinished, pageBoxScrollBehavior, pageBoxScrollTop, summaryWords, WHOSE_FIRST_WORDS, type ReviewSummary } from '../review/check-answers-words';
// import { WEALFLOW_THEME } from './wealflow-theme';
import { FIND_PILL_CLEARANCE, FIND_PILL_CLEARANCE_PHONE, WEALFLOW_THEME } from './wealflow-theme';
import { openReviewOrigin } from './open-review-origin';
import { backWords, NOT_ALL_COUNTED_WORDS, originParams, PLACE_FAILED_WORDS, PLACE_LOADING_WORDS, type PlaceRead, queueBar, queueParam, QUEUE_PARAM, readsQueueAgain, reviewOrigin } from '../review/review-origin';
import { loadReviewPlace } from '../check-queue/load-queue';
import { PANE_COLORS, withDisabled } from '../review/facts-pane-model';
import './check-answers.css';

import { createContext, useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { CoreApiClient } from 'twenty-client-sdk/core';
import { AppPath, navigate, useLocation, useRecordId } from 'twenty-sdk/front-component';

type DocumentFile = { fileId: string; url?: string; label?: string };
type ReviewDocument = {
  id: string;
  name: string;
  status: string;
  pageCount?: number | null;
  failureReason?: string | null;
  attachment?: DocumentFile[] | null;
  pageWords?: DocumentFile[] | null;
  pageImages?: DocumentFile[] | null;
  pagesReadAt?: string | null;
  readingSummary?: string | null;
  personId?: string | null;
  companyId?: string | null;
  documentFamily?: string | null;
  clientSetBy?: string | null;
  attachOutcome?: string | null;
};
type DocumentReviewProps = {
  children: ReactNode;
  selection?: { pageNumber: number | null; boxX: number | null; boxY: number | null; boxWidth: number | null; boxHeight: number | null; fieldName: string; fieldLabel?: string | null } | null;
  page: number;
  onPageChange: (page: number) => void;
  onReadingStatus: (status: string) => void;
  summary?: ReviewSummary | null;
};

// What the answers need from the page beside them: a page's picture, and a way to open it.
export type ReviewPage = { pageImageUrl: (page: number) => string | undefined; showPage: (returnFocus?: () => void) => void };
export const ReviewPageContext = createContext<ReviewPage>({ pageImageUrl: () => undefined, showPage: () => undefined });

// The client's name for the header, read from the person or company the document is on.
const loadClientName = async (documentId: string): Promise<string | null> => {
  const client = new CoreApiClient();
  const result = await client.query({ extractedDocuments: { __args: { filter: { id: { eq: documentId } }, first: 1 }, edges: { node: { personId: true, companyId: true } } } });
  const node = result.extractedDocuments?.edges[0]?.node;
  if (node?.personId) {
    const people = await client.query({ people: { __args: { first: 1, filter: { id: { eq: node.personId } } }, edges: { node: { name: { firstName: true, lastName: true } } } } });
    const name = people.people?.edges[0]?.node?.name;
    return [name?.firstName, name?.lastName].filter(Boolean).join(' ') || null;
  }
  if (node?.companyId) {
    const companies = await client.query({ companies: { __args: { first: 1, filter: { id: { eq: node.companyId } } }, edges: { node: { name: true } } } });
    const name = companies.companies?.edges[0]?.node?.name;
    return typeof name === 'string' && name !== '' ? name : null;
  }
  return null;
};

const { color, font } = WEALFLOW_THEME;
const AUTO_ATTACH_CHECKS = 5;
const sameFiles = (left?: DocumentFile[] | null, right?: DocumentFile[] | null) =>
  (left ?? []).map((item) => item.fileId).join() === (right ?? []).map((item) => item.fileId).join();

export const DocumentReview = ({ children, selection, page, onPageChange, onReadingStatus, summary = null }: DocumentReviewProps) => {
  const documentId = useRecordId();
  const highlightRef = useRef<HTMLDivElement | null>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const pageBoxRef = useRef<HTMLDivElement | null>(null);
  // the request 11-22: only the page box scrolls to the line; scrollIntoView moved the whole screen
  // const imageScroll = () => highlightRef.current?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' });
  const imageScroll = () => {
    const box = pageBoxRef.current;
    const mark = highlightRef.current;
    if (!box || !mark) return;
    box.scrollTo({ top: pageBoxScrollTop(box.scrollTop, box.getBoundingClientRect(), mark.getBoundingClientRect(), box.clientHeight), behavior: pageBoxScrollBehavior(globalThis.matchMedia?.bind(globalThis)) });
  };
  useEffect(() => {
    if (selection?.pageNumber && selection.pageNumber !== page) onPageChange(selection.pageNumber);
    const timer = setTimeout(imageScroll, 80);
    return () => clearTimeout(timer);
  }, [selection, onPageChange]);
  const location = useLocation();
  const search = new URLSearchParams(location?.search ?? '');
  const origin = reviewOrigin(search);
  const queue = queueParam(search);
  const rereadQueue = readsQueueAgain(search);
  const [placeRead, setPlaceRead] = useState<PlaceRead | null>(null);
  const [placeTries, setPlaceTries] = useState(0);
  useEffect(() => {
    if (!rereadQueue || !documentId) return undefined;
    let active = true;
    const client = new CoreApiClient();
    loadReviewPlace((request) => client.query(request as never), documentId)
      .then((place) => { if (active) setPlaceRead({ documentId, place }); })
      .catch(() => { if (active) setPlaceRead({ documentId, failed: true }); });
    return () => { active = false; };
  }, [documentId, rereadQueue, placeTries]);
  const bar = queueBar(search, documentId, placeRead);
  const noPrevious = bar.kind !== 'place' || !bar.place.previousId;
  const noNext = bar.kind !== 'place' || !bar.place.nextId;
  const retryPlace = () => { setPlaceRead(null); setPlaceTries((tries) => tries + 1); };
  const openDocument = (id: string | undefined) => {
    if (!id) return;
    void navigate(AppPath.RecordShowPage, { objectNameSingular: 'extractedDocument', objectRecordId: id }, {
      ...originParams(origin), [QUEUE_PARAM]: queue,
    });
  };
  const [document, setDocument] = useState<ReviewDocument | null>(null);
  const [error, setError] = useState(false);
  const [questionOpen, setQuestionOpen] = useState(false);
  const [clientName, setClientName] = useState<string | null>(null);
  const [pageOpen, setPageOpen] = useState(false);
  const previewRef = useRef<HTMLElement | null>(null);
  const returnFocus = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    let readyChecks = 0;
    setDocument(null);
    setError(false);
    setClientName(null);
    setPageOpen(false);
    const requestedPage = Number(new URLSearchParams(location?.search ?? '').get('page'));
    onPageChange(Number.isSafeInteger(requestedPage) && requestedPage >= 1 && requestedPage <= 300 ? requestedPage : 1);
    const refresh = async () => {
      if (!documentId) return;
      let keepReading = true;
      try {
        const result = await new CoreApiClient().query({ extractedDocuments: {
          __args: { filter: { id: { eq: documentId } }, first: 1 },
          edges: { node: { id: true, name: true, status: true, pageCount: true, failureReason: true,
            attachment: { fileId: true, label: true, url: true }, pageImages: { fileId: true, label: true, url: true }, pageWords: { fileId: true }, pagesReadAt: true, readingSummary: true, personId: true, companyId: true, documentFamily: true, clientSetBy: true, attachOutcome: true } },
        } });
        if (!active) return;
        const next = result.extractedDocuments?.edges[0]?.node as ReviewDocument | undefined;
        if (!next) { setError(true); return; }
        // A new signed URL must not reload the PDF at each progress check.
        setDocument((current) => ({ ...next, attachment: current && current.attachment?.[0]?.fileId === next.attachment?.[0]?.fileId ? current.attachment : next.attachment,
          pageImages: current && current.status === 'READY' && sameFiles(current.pageImages, next.pageImages) ? current.pageImages : next.pageImages }));
        setError(false);
        onReadingStatus(next.status);
        // #987: the app may put a ready document on its client a few seconds after READY
        readyChecks = next.status === 'READY' ? readyChecks + 1 : 0;
        const mayAutoAttach = next.status === 'READY' && !next.personId && !next.companyId && AUTO_ATTACH_FAMILIES.includes(next.documentFamily ?? '') && readyChecks <= AUTO_ATTACH_CHECKS;
        keepReading = next.status === 'UPLOADED' || next.status === 'PROCESSING' || mayAutoAttach;
      } catch { if (active) setError(true); }
      if (active && keepReading) timer = setTimeout(refresh, 3000);
    };
    void refresh();
    return () => { active = false; clearTimeout(timer); };
  }, [documentId, onPageChange, onReadingStatus]);
  const ready = document?.status === 'READY';
  useEffect(() => {
    if (!documentId || !ready || questionOpen) return undefined;
    let active = true;
    loadClientName(documentId)
      .then((name) => {
        if (active) setClientName(name);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [documentId, ready, questionOpen, document?.personId, document?.companyId]);
  const showPage = useCallback((back?: () => void) => {
    returnFocus.current = back;
    setPageOpen(true);
    setTimeout(() => previewRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 80);
  }, []);
  const hidePage = () => {
    setPageOpen(false);
    returnFocus.current?.();
  };
  const file = document?.attachment?.[0];
  const isPdf = /\.pdf$/i.test(file?.label ?? document?.name ?? '');
  const isImage = /\.(png|jpe?g|webp|gif)$/i.test(file?.label ?? document?.name ?? '');
  const pageCount = document?.pageCount;
  const firstPage = page <= 1;
  const lastPage = !pageCount || page >= pageCount;
  const showHighlight = selection?.pageNumber === page && [selection.boxX, selection.boxY, selection.boxWidth, selection.boxHeight].every((value) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1) && (selection.boxWidth ?? 0) > 0 && (selection.boxHeight ?? 0) > 0;
  const pageImage = document?.pageImages?.find((image) => Number(image.label?.match(/page-(\d+)/)?.[1]) === page);
  const progress = document?.status === 'READY' ? 'Ready to review'
    : document?.status === 'UPLOADED' ? 'Waiting to read…'
    : document?.status === 'PROCESSING' ? document.pagesReadAt ? 'Extracting fields…'
      : pageCount ? `Reading ${document.pageWords?.length ?? 0} of ${pageCount} pages…` : 'Reading document…'
    : document?.status === 'WAITING_FOR_BUDGET' ? 'Waiting for budget'
    : document?.status === 'FAILED' ? 'Reading failed'
    : document?.status === 'REJECTED' ? 'File not accepted' : 'Loading document…';
  const pageImageUrl = (at: number) => document?.pageImages?.find((image) => Number(image.label?.match(/page-(\d+)/)?.[1]) === at)?.url;
  // whose is it comes first and alone: the answers and the page wait under it, still loaded
  const answersHidden = Boolean(documentId) && ready && questionOpen;
  const title = document === null ? 'Review document' : headerTitle(documentTitle(document.documentFamily, summary?.year ?? null), clientName);
  const subline = !ready ? progress : answersHidden ? WHOSE_FIRST_WORDS : summary !== null ? summaryWords(summary) : progress;
  return <ReviewPageContext.Provider value={{ pageImageUrl, showPage }}>
  <div style={styles.container} data-review-layout>
    {bar.kind !== 'none' && <nav aria-label="Document review queue" aria-busy={bar.kind === 'loading'} style={styles.queueBar}>
      {bar.kind === 'failed' ? <>
        <p role="alert" style={styles.queueProblem}>{PLACE_FAILED_WORDS}</p>
        <button type="button" style={styles.button} onClick={retryPlace}>Retry</button>
      </> : <>
        <button type="button" style={withDisabled(styles.button, noPrevious)} disabled={noPrevious} onClick={() => bar.kind === 'place' && openDocument(bar.place.previousId)}>Previous document</button>
        <p role="status" style={styles.queueWords}>{bar.kind === 'place' ? <><strong>Document {bar.place.position} of {bar.place.total}</strong>{!bar.place.complete && <> · {NOT_ALL_COUNTED_WORDS}</>}</> : PLACE_LOADING_WORDS}</p>
        <button type="button" style={withDisabled(styles.button, noNext)} disabled={noNext} onClick={() => bar.kind === 'place' && openDocument(bar.place.nextId)}>Next document</button>
      </>}
    </nav>}
    <header style={styles.header}>
      {origin !== null && <button type="button" style={styles.button} onClick={() => void openReviewOrigin(origin)}>{backWords(origin)}</button>}
      <div style={{ flex: '1 1 240px', minWidth: 0 }}><h2 style={{ margin: 0, fontSize: 18, overflowWrap: 'anywhere' }}>{title}</h2><p role="status" style={{ margin: '6px 0 0', color: color.textSecondary, fontVariantNumeric: 'tabular-nums' }}>{subline}</p></div>
      {file?.url && <a href={file.url} target="_blank" rel="noreferrer" style={styles.link}>{isPdf ? 'Open original PDF' : 'Open original file'}</a>}
    </header>
    {error && <p role="alert">Could not refresh this document. Check your connection or reload the page.</p>}
    {document?.failureReason && <p role="alert">{document.failureReason}</p>}
    {documentId && document?.status === 'READY' && (isCompanyFamily(document.documentFamily)
      ? <WhichCompany documentId={documentId} companyId={document.companyId} documentFamily={document.documentFamily} origin={origin} companySetBy={document.clientSetBy} attachOutcome={document.attachOutcome} reviewFinished={isReviewFinished(summary)} onQuestionOpen={setQuestionOpen} />
      : <WhoIsThisFor documentId={documentId} personId={document.personId} documentFamily={document.documentFamily} origin={origin} clientSetBy={document.clientSetBy} reviewFinished={isReviewFinished(summary)} onQuestionOpen={setQuestionOpen} />)}
    {!answersHidden && <ReadingCoverage summary={document?.readingSummary} />}
    <div style={{ ...styles.columns, ...(answersHidden ? { display: 'none' } : {}) }}>
      <section ref={previewRef} aria-label="Document preview" style={styles.preview} data-review-preview data-page-open={pageOpen ? 'true' : 'false'}>
        <div style={styles.toolbar}>
          <strong style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{document?.name ?? 'Document'}</strong>
          {isPdf && <>
            <button type="button" disabled={firstPage} onClick={() => onPageChange(page - 1)} style={withDisabled(styles.button, firstPage)}>Previous page</button>
            <span>Page {page}{pageCount ? ` of ${pageCount}` : ''}</span>
            <button type="button" disabled={lastPage} onClick={() => onPageChange(page + 1)} style={withDisabled(styles.button, lastPage)}>Next page</button>
          </>}
          <button type="button" data-review-hide-page style={styles.button} onClick={hidePage}>Hide page</button>
        </div>
        {isPdf ? <div ref={pageBoxRef} style={styles.pdf}>
          {pageImage?.url ? <div style={{ position: 'relative', width: '100%' }}>
            <img ref={imageRef} alt={`Page ${page} of the document`} src={pageImage.url} onLoad={imageScroll} style={{ display: 'block', width: '100%', height: 'auto' }} />
            {showHighlight && selection && <div ref={highlightRef} role="mark" aria-label={`Source: ${selection.fieldLabel || selection.fieldName}`} style={{ position: 'absolute', left: `${(selection.boxX ?? 0) * 100}%`, top: `${(selection.boxY ?? 0) * 100}%`, width: `${(selection.boxWidth ?? 0) * 100}%`, height: `${(selection.boxHeight ?? 0) * 100}%`, boxSizing: 'border-box', border: `2px solid ${color.sourceEdge}`, background: color.sourceFill, boxShadow: `0 0 0 2px ${color.sourceRing}`, pointerEvents: 'none' }} />}
          </div>
            : <p style={{ padding: 24, color: color.pageViewerText }}>{document?.status === 'PROCESSING' || document?.status === 'UPLOADED' ? 'Preparing this page… You can open the original PDF while it is being read.' : 'This page has no prepared preview. Open the original PDF to view it.'}</p>}
        </div>
          : file?.url && isImage ? <img alt="Uploaded document" src={file.url} style={{ width: '100%', objectFit: 'contain' }} />
          : <p style={{ padding: 16 }}>{document ? 'Use Open original file to view this file.' : 'Loading preview…'}</p>}
      </section>
      <section aria-label="Answers" style={styles.values} data-review-answers>{children}</section>
    </div>
  </div>
  </ReviewPageContext.Provider>;
};

export const ReadingCoverage = ({ summary }: { summary?: string | null }) => {
  let reading: { facts?: number; lines?: { read?: string[]; held?: string[]; blank?: string[]; notPrinted?: number; heldPageNotRead?: string[]; pagesNotRead?: number[]; offListHeld?: string[]; offListBlank?: string[] }; singleFields?: Record<string, string>; formInventory?: { fields?: number; nativeFields?: number; pages?: number; rejected?: number; states?: Record<string, number>; inputTokens?: number; outputTokens?: number; durationMs?: number } };
  try { reading = JSON.parse(summary ?? 'null'); } catch { return null; }
  if (!reading || !reading.lines) return null;
  const { lines } = reading;
  return <details style={{ padding: '8px 16px', border: `1px solid ${color.lineStrong}`, borderRadius: 6 }}>
    <summary>{coverageSummary(reading.facts, lines)}</summary>
    {reading.formInventory && <>
      <p>Full form inventory: {reading.formInventory.fields ?? 0} entries · {reading.formInventory.nativeFields ?? 0} native PDF fields · {reading.formInventory.pages ?? 0} pages read by AI.</p>
      <p>{Object.entries(reading.formInventory.states ?? {}).map(([state, count]) => `${state}: ${count}`).join(' · ')}</p>
      {!!reading.formInventory.rejected && <p role="alert">{reading.formInventory.rejected} field proposals failed evidence checks. This inventory requires a completeness check against the original.</p>}
    </>}
    <p>Blank and absent lines have no extracted value. Held values need review against the document.</p>
    <p>{blankLinesWords(lines, lines.notPrinted)}</p>
    {!!lines.read?.length && <p>Filled line codes: {lines.read.join(', ')}</p>}
    {linesToCheck(lines).length > 0 && <p>Line codes to check: {linesToCheck(lines).join(', ')}</p>}
    {!!lines.heldPageNotRead?.length && <p>{linesNotReadWords(lines.heldPageNotRead.length, lines.pagesNotRead ?? [])}</p>}
    {reading.singleFields && <p>Identification fields: {Object.entries(reading.singleFields).map(([field, outcome]) => `${field.replace('t1.', '').replace(/_/g, ' ')}: ${outcome}`).join(' · ')}</p>}
  </details>;
};

// the room under the answers for Find; check-answers.css swaps in the phone pill's room at 768px and below
const FIND_ROOM = `var(--answers-find-room, ${FIND_PILL_CLEARANCE})`;

const styles: Record<string, CSSProperties> = {
  container: { display: 'flex', flexDirection: 'column', gap: 12, fontFamily: font.family, color: color.text, minWidth: 0 },
  header: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', padding: '12px 16px' },
  // one height for finding, failed and found, so the page below never jumps
  queueBar: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', padding: '12px 16px', minHeight: 56, boxSizing: 'border-box' },
  queueWords: { margin: 0, flex: '1 1 200px', textAlign: 'center', fontVariantNumeric: 'tabular-nums' },
  queueProblem: { margin: 0, flex: '1 1 200px' },
  columns: { display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'stretch' },
  preview: { flex: '1 1 520px', minWidth: 0, border: `1px solid ${color.lineStrong}`, borderRadius: 8, overflow: 'hidden' },
  // values: { flex: '1 1 360px', minWidth: 0, maxHeight: 760, overflow: 'auto' },
  // the scroll padding keeps a row brought into view by keyboard or click (scrollIntoView) clear of Find too
  values: { flex: '1 1 360px', minWidth: 0, maxHeight: 760, overflow: 'auto', paddingBottom: FIND_ROOM, scrollPaddingBottom: FIND_ROOM, ['--answers-find-room-phone' as string]: FIND_PILL_CLEARANCE_PHONE },
  toolbar: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', padding: 12, borderBottom: `1px solid ${color.lineStrong}` },
  pdf: { display: 'block', width: '100%', height: 680, overflow: 'auto', border: 0, background: color.pageViewer },
  // the answers pane's control edge: 3:1 on the page in both themes, where lineStrong is about 1.2:1
  button: { minHeight: 32, border: `1px solid ${PANE_COLORS.controlEdge}`, borderRadius: 6, background: color.background, color: 'inherit', padding: '4px 8px', cursor: 'pointer' },
  link: { color: color.accent, fontSize: 13 },
};
