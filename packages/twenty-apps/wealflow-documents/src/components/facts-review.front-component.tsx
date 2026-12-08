import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { CoreApiClient } from 'twenty-client-sdk/core';
import { RestApiClient } from 'twenty-client-sdk/rest';
import { defineFrontComponent, PageLayoutType } from 'twenty-sdk/define';
import { useFrontComponentExecutionContext, useLocation } from 'twenty-sdk/front-component';
import { IconCheck } from 'twenty-ui/icon';
import { Button } from 'twenty-ui/primitives/input';
// the request 11-23: no cards
// import { Card } from 'twenty-ui/primitives/surfaces';

// import { DocumentReview, ReviewPageContext } from './document-review';
import { DocumentReview } from './document-review';
import { KitTheme } from './kit-theme';
import { LINE, WEALFLOW_THEME, type PillTone } from './wealflow-theme';

import { EXTRACTED_DOCUMENT_UNIVERSAL_IDENTIFIER } from '../objects/extracted-document.object';
import {
  bulkMessage,
  editOutcome,
  editorAfterUnsent,
  editorStartValue,
  factTitle,
  factValue,
  fieldValueShown,
  groupFacts,
  isConfirmed,
  isSinFact,
  // KEYS_HINT_HIDDEN_QUERY,
  NOTHING_CHANGED,
  PANE_COLORS,
  paneCounts,
  bulkRowCounts,
  paneKeyAction,
  REFUSAL_WORDS,
  noValuesLine,
  readingProgress,
  REJECT_REASONS,
  readTaxYear,
  rowYearTag,
  // showKeysHint,
  taxYearWaitLine,
  type PaneFact,
  type ReadingProgress,
} from '../review/facts-pane-model';
import { readAllPages } from '../paging/read-pages';
import { createFocusRetries } from '../review/focus-retries';
// import { isHeld } from '../review/held-facts';
import { approvesNothing } from '../review/held-facts';
import { approveAllOnLines, paneRows, rowIdOf } from '../review/line-rows';
import { REVIEW_FACT_ROUTE_PATH } from '../review/review-fact-route-path';
import { approveAllBodies, approveAllBody, approveBody, approveReadyBody, BLANK_ON_PAGE_REASON, editBody, LINE_REFERENCE_REASON, NOT_ON_PAGE_REASON, notOnPageBodies, rejectBody, resolveBodies, resolveTargets, type ReviewBody } from '../review/review-calls';
// import { APPROVE_ALL_TOO_MANY_WORDS, APPROVE_ALL_WORDS, approveAllDoneWords, approveAllTooMany, BLANK_ON_PAGE_ROW_WORDS, cardKeyTarget, CHECK_PILL_WORDS, checkCards, LINE_REFERENCE_ROW_WORDS, linesReadTwice, resolveHintWords, NOT_ON_PAGE_ROW_WORDS, RETRY_APPROVE_ALL_WORDS, reviewSummary, rowDecidedWords, rowNeedsCheck, sharedFormName, tableRows, tableYear, undecidedFacts, withoutFormName, yearValueWords, type AnswerRow, type ReviewSummary } from '../review/check-answers-words';
import { APPROVE_ALL_TOO_MANY_WORDS, APPROVE_ALL_WORDS, approveAllDoneWords, canChange, CHANGE_WORDS, openFacts, reopenRow, settleRow, yearsToApprove, approveAllTooMany, BLANK_ON_PAGE_ROW_WORDS, cardKeyTarget, CHECK_PILL_WORDS, checkCards, LINE_REFERENCE_ROW_WORDS, linesReadTwice, resolveHintWords, NOT_ON_PAGE_ROW_WORDS, RETRY_APPROVE_ALL_WORDS, reviewSummary, rowDecidedWords, rowNeedsCheck, sharedFormName, tableRows, tableYear, withoutFormName, yearValueWords, type AnswerRow, type ReviewSummary } from '../review/check-answers-words';
import { FACTS_REVIEW_FRONT_COMPONENT_UNIVERSAL_IDENTIFIER } from '../review/document-page-ids';
import { cardItems, shownCards } from '../review/yes-no-group';

// Twenty returns at most 200 rows a page whatever `first` asks (#783).
const { card, color, font, look, radius, spacing } = WEALFLOW_THEME;
const FACTS_PAGE_SIZE = 200;
const MAX_FACT_PAGES = 5;
const OTHER_REASON = 'Other';
const CONNECTION_WORDS = 'Couldn’t save that. Check your connection, then try again.';
const NOTHING_CHANGED_IN_ROW = 'Nothing changed.';
const FOCUS_RETRY_DELAYS_MS = [0, 60, 200, 500];
// the request 11-22: a sure answer carries no status tag
// const NEEDS_REVIEW_WORDS = 'Needs review';
// const STATUS_TONES: Record<string, PillTone> = { APPROVED: look.status.done, EDITED: 'neutral', REJECTED: 'danger' };

const paneTitle = (fact: PaneFact) => { const title = factTitle(fact.fieldName); return { ...title, name: fact.fieldLabel || title.name }; };

// const displayFieldValue = (fact: PaneFact, revealed: boolean) => fact.extractionState === 'blank' ? 'Blank' : fact.extractionState === 'unreadable' ? 'Unreadable' : fact.extractionState === 'checked' ? 'Yes' : fact.extractionState === 'unchecked' ? 'No' : factValue(fact, revealed);
const displayFieldValue = (fact: PaneFact, revealed: boolean) => fieldValueShown(fact, revealed);

type Mode = 'view' | 'edit' | 'reject';
// where the reviewer works: the cards of answers to check, or the full list
type Region = 'cards' | 'list';
type LoadState =
  | { kind: 'loading' }
  | { kind: 'error'; savedFirst: boolean }
  | { kind: 'ready'; facts: PaneFact[]; complete: boolean };
type RouteSuccess = { ok: true; decided: unknown[]; heldCount: number };
type RouteAnswer = RouteSuccess | { ok: false; code: string };

const textOrNull = (value: unknown) => (typeof value === 'string' && value !== '' ? value : null);
const numberOrNull = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null);

type FactNode = Record<string, unknown>;

const readField = (node: unknown, key: string): unknown =>
  typeof node === 'object' && node !== null ? (node as FactNode)[key] : undefined;

const toPaneFact = (node: FactNode): PaneFact => {
  const reviewerName = readField(node.reviewedBy, 'name');
  const first = textOrNull(readField(reviewerName, 'firstName'));
  const last = textOrNull(readField(reviewerName, 'lastName'));
  return {
    id: String(node.id),
    fieldName: textOrNull(node.fieldName) ?? '',
    fieldLabel: textOrNull(node.fieldLabel),
    extractionState: textOrNull(node.extractionState),
    extractedValue: textOrNull(node.extractedValue),
    editedValue: textOrNull(node.editedValue),
    status: textOrNull(node.status) ?? 'PENDING',
    holdReason: textOrNull(node.holdReason),
    reviewRound: numberOrNull(node.reviewRound),
    pageNumber: numberOrNull(node.pageNumber),
    boxX: numberOrNull(node.boxX),
    boxY: numberOrNull(node.boxY),
    boxWidth: numberOrNull(node.boxWidth),
    boxHeight: numberOrNull(node.boxHeight),
    rejectReason: textOrNull(node.rejectReason),
    // A stamp the guard cleared has no reviewer; history then asks for the value to be decided again.
    reviewedAt: textOrNull(node.reviewedAt),
    reviewerName: first !== null || last !== null ? [first, last].filter((part) => part !== null).join(' ') : null,
    readAt: textOrNull(node.createdAt),
    valueYear: numberOrNull(node.valueYear),
    valueYearBasis: textOrNull(node.valueYearBasis),
  };
};

const loadFacts = async (documentId: string): Promise<{ facts: PaneFact[]; complete: boolean }> => {
  const client = new CoreApiClient();
  // Twenty gives at most 200 rows a page, so the list is read page by page (#783). A throw reaches the caller.
  const read = await readAllPages(async (after) => {
    const result = await client.query({
    extractedFacts: {
      __args: {
        filter: { extractedDocumentId: { eq: documentId } },
        // id last: the cursor needs a total order, or a page can repeat or skip rows.
        orderBy: [{ pageNumber: 'AscNullsLast' }, { createdAt: 'AscNullsLast' }, { id: 'AscNullsLast' }],
        first: FACTS_PAGE_SIZE,
        ...(after !== undefined ? { after } : {}),
      },
      pageInfo: { hasNextPage: true, endCursor: true },
      edges: {
        node: {
          id: true,
          fieldName: true,
          fieldLabel: true,
          extractionState: true,
          extractedValue: true,
          editedValue: true,
          status: true,
          holdReason: true,
          reviewRound: true,
          pageNumber: true,
          boxX: true,
          boxY: true,
          boxWidth: true,
          boxHeight: true,
          rejectReason: true,
          reviewedAt: true,
          createdAt: true,
          valueYear: true,
          valueYearBasis: true,
          reviewedBy: { name: { firstName: true, lastName: true } },
        },
      },
    },
  });
    const edges: { node: FactNode }[] = result?.extractedFacts?.edges ?? [];
    return {
      nodes: edges.map((edge) => toPaneFact(edge.node)),
      hasNextPage: result?.extractedFacts?.pageInfo?.hasNextPage,
      endCursor: result?.extractedFacts?.pageInfo?.endCursor,
    };
  }, MAX_FACT_PAGES);
  return { facts: read?.nodes ?? [], complete: read?.complete ?? false };
};

// How far the reading is (#788). A list with no values asks for it; a failure only drops the count.
const loadReadingProgress = async (documentId: string): Promise<ReadingProgress | null> => {
  try {
    const result = await new CoreApiClient().query({
      extractedDocuments: {
        __args: { filter: { id: { eq: documentId } }, first: 1 },
        edges: { node: { status: true, pagesReadAt: true, pageCount: true, pageWords: { label: true } } },
      },
    } as never);
    const edges: { node: Record<string, unknown> }[] = (result as never)?.['extractedDocuments']?.['edges'] ?? [];
    return edges.length === 1 ? readingProgress(edges[0].node) : null;
  } catch {
    return null;
  }
};

const sendReview = async (body: Record<string, string | string[]>): Promise<RouteAnswer> =>
  (await new RestApiClient().post(`/s${REVIEW_FACT_ROUTE_PATH}`, body)) as RouteAnswer;

const formatTime = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

const useCurrentRecordId = (): string | null =>
  useFrontComponentExecutionContext(
    (context) =>
      context.recordId ?? (context.selectedRecordIds.length === 1 ? context.selectedRecordIds[0] : null),
  );

// the request 11-23: the keys still work, the hint is not printed
/*
// Follows the widget's width live, so turning a phone or resizing the panel updates the hint.
const useKeysHintShown = (): boolean => {
  const [shown, setShown] = useState(() => showKeysHint(globalThis.matchMedia?.bind(globalThis)));
  useEffect(() => {
    if (typeof globalThis.matchMedia !== 'function') return undefined;
    const query = globalThis.matchMedia(KEYS_HINT_HIDDEN_QUERY);
    const update = () => setShown(!query.matches);
    update();
    query.addEventListener?.('change', update);
    return () => query.removeEventListener?.('change', update);
  }, []);
  return shown;
};
*/

type FactsReviewPaneProps = { onSelectPage: (page: number) => void; onSelectFact: (fact: PaneFact | null) => void; readingStatus: string | null; onSummary: (summary: ReviewSummary | null) => void };

const FactsReviewPane = ({ onSelectPage, onSelectFact, readingStatus, onSummary }: FactsReviewPaneProps) => {
  const location = useLocation();
  const requestedFactId = new URLSearchParams(location?.search ?? '').get('factId');
  const documentId = useCurrentRecordId();
  // const keysHintShown = useKeysHintShown();
  const [load, setLoad] = useState<LoadState>({ kind: 'loading' });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>('view');
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState<{ text: string; isError: boolean } | null>(null);
  // ticket 1228: a refusal that belongs to one row shows on that row, never at the top of the table
  // const [rowRefusal, setRowRefusal] = useState<{ rowId: string; text: string } | null>(null);
  // press: a new alert each time, so a second press on the same row is announced again
  const [rowRefusal, setRowRefusal] = useState<{ rowId: string; text: string; press: number } | null>(null);
  const [newValue, setNewValue] = useState('');
  const [rejectChoice, setRejectChoice] = useState<string>(REJECT_REASONS[0]);
  const [otherReason, setOtherReason] = useState('');
  const [listFocused, setListFocused] = useState(false);
  const [reading, setReading] = useState<ReadingProgress | null>(null);
  // the request 11-23: one table, no cards
  // const [region, setRegion] = useState<Region>('cards');
  const [region, setRegion] = useState<Region>('list');
  // the request 11-23: no cards to focus
  // const [cardsFocused, setCardsFocused] = useState(false);
  // a line's two years fixed together: one field per year still to decide
  const [yearDrafts, setYearDrafts] = useState<Readonly<Record<string, string>>>({});
  const [approveAllFailed, setApproveAllFailed] = useState(false);
  // decided cards the reviewer opened again with Change
  // const [reopened, setReopened] = useState<ReadonlySet<string>>(new Set());
  // const [, setReopened] = useState<ReadonlySet<string>>(new Set());
  // walkthrough 11-25: decided rows the reviewer opened again with Change
  const [reopened, setReopened] = useState<ReadonlySet<string>>(new Set());
  // const [yesNoOpen, setYesNoOpen] = useState(false);
  const [yesNoOpen] = useState(false);
  // the request 11-23: Mark all as No went with the questions' card
  // const [markProgress, setMarkProgress] = useState<MarkNoProgress | null>(null);
  // const [markNoProblem, setMarkNoProblem] = useState<{ documentId: string; words: string } | null>(null);
  // a second press lands before React re-renders with sending set, so the run guards itself too
  // const markingNo = useRef(false);
  // the request 11-23: Show page and the crop went with the cards, and they were all that used it
  // const reviewPage = useContext(ReviewPageContext);
  const cardsRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  const editInputRef = useRef<HTMLInputElement | null>(null);
  const firstReasonRef = useRef<HTMLInputElement | null>(null);
  const [focusRetries] = useState(() => createFocusRetries(FOCUS_RETRY_DELAYS_MS));
  const stopFocusRetries = focusRetries.stop;
  // Show reveals one SIN on one document; leaving the value or the document hides it again.
  const [revealed, setRevealed] = useState<{ documentId: string; factId: string } | null>(null);
  // Enter held down in an editor would submit it again and again.
  const heldEnter = useRef(false);

  useEffect(() => focusRetries.stop, [focusRetries]);

  // A reload that finishes after the reviewer moved to another document must not replace its list.
  // Set when a document change commits, not during render, and cleared on unmount.
  const currentDocumentId = useRef(documentId);
  useLayoutEffect(() => {
    currentDocumentId.current = documentId;
    return () => {
      currentDocumentId.current = null;
    };
  }, [documentId]);

  const refresh = useCallback(async () => {
    if (documentId === null) return;
    try {
      const loaded = await loadFacts(documentId);
      const progress = loaded.facts.length === 0 ? await loadReadingProgress(documentId) : null;
      if (currentDocumentId.current !== documentId) return;
      setReading(progress);
      setLoad({ kind: 'ready', ...loaded });
      // #891: a value folded under a row (a link can name one) opens that row.
      setSelectedId(
        (current) =>
          rowIdOf(current, loaded.facts) ?? rowIdOf(requestedFactId, loaded.facts) ?? groupFacts(paneRows(loaded.facts).listed).order[0]?.id ?? null,
      );
    } catch {
      if (currentDocumentId.current === documentId) setLoad({ kind: 'error', savedFirst: false });
    }
  }, [documentId, requestedFactId]);

  useEffect(() => {
    void refresh();
  }, [refresh, readingStatus]);

  useEffect(() => {
    if (readingStatus !== 'UPLOADED' && readingStatus !== 'PROCESSING') return;
    const timer = setInterval(() => { void refresh(); }, 3000);
    return () => clearInterval(timer);
  }, [refresh, readingStatus]);

  const facts = load.kind === 'ready' ? load.facts : [];
  // #891: `facts` is what is stored; `listed` is one value per row, the list the reviewer sees.
  // the folded copies' evidence lived in the sure answers' details
  // const { listed } = useMemo(() => paneRows(facts), [facts]);
  // CR-2 P2 on PR 1262: the folded copies say whether a decided row may be changed
  const { listed, foldedUnder } = useMemo(() => paneRows(facts), [facts]);
  // const grouped = useMemo(() => groupFacts(listed), [listed]);
  const counts = useMemo(() => paneCounts(facts), [facts]);
  const readYear = useMemo(() => readTaxYear(facts), [facts]);
  // const taxYearRowExists = useMemo(() => hasTaxYearRow(facts), [facts]);
  // const showRowYears = useMemo(() => yearsDiffer(listed, readYear), [listed, readYear]);
  const yearWait = useMemo(() => taxYearWaitLine(listed, readYear), [listed, readYear]);
  const cards = useMemo(() => checkCards(listed), [listed]);
  const cardList = useMemo(() => cardItems(cards), [cards]);
  const shown = useMemo(() => shownCards(cardList, yesNoOpen), [cardList, yesNoOpen]);
  // const twins = useMemo(() => clientPageTwins(listed), [listed]);
  // the request 11-22: the sure answers are plain rows under the ones to check, a line's years in one row
  // const yearOf = (fact: PaneFact) => rowYearTag(fact, true, readYear);
  const yearOf = (fact: PaneFact) => tableYear(rowYearTag(fact, true, readYear));
  // const sureRows = useMemo(() => answerRows(listed.filter((fact) => !isHeld(fact)), yearOf), [listed, readYear]);
  // const sureOrder = useMemo(() => sureRows.map((row) => row.facts[0]), [sureRows]);
  // const linesWithYears = useMemo(() => new Set(listed.filter((fact, index) => listed.findIndex((other) => other.fieldName === fact.fieldName) !== index).map((fact) => fact.fieldName)), [listed]);
  const linesWithYears = useMemo(() => linesReadTwice(listed), [listed]);
  const valueOf = (fact: PaneFact) => displayFieldValue(fact, isRevealed(fact));
  // the request 11-23: one table beside the page, the answers to check first
  const answerTable = useMemo(() => tableRows(listed, yearOf), [listed, readYear]);
  const tableOrder = useMemo(() => answerTable.map((row) => row.facts[0]), [answerTable]);
  const formName = useMemo(() => sharedFormName(answerTable.map((row) => paneTitle(row.facts[0]).name)), [answerTable]);
  const bulk = useMemo(() => approveAllOnLines(facts, isSinFact), [facts]);
  const tooMany = approveAllTooMany(bulk.length, load.kind !== 'ready' || load.complete);
  // const pageTag = (fact: PaneFact) => (twins.has(fact.id) ? CLIENT_PAGE_WORDS : null);
  const summary = useMemo(() => (load.kind === 'ready' && listed.length > 0 ? reviewSummary(listed, readYear, counts.ready) : null), [load.kind, listed, readYear, counts.ready]);
  useEffect(() => {
    onSummary(summary);
  }, [summary, onSummary]);
  const selected = listed.find((fact) => fact.id === selectedId) ?? null;
  // const selectedFolded = selected === null ? [] : (foldedUnder.get(selected.id) ?? []);
  useEffect(() => { onSelectFact(selected); }, [selected?.id, selected?.pageNumber, selected?.boxX, selected?.boxY, selected?.boxWidth, selected?.boxHeight, onSelectFact]);
  const isRevealed = (fact: PaneFact) =>
    revealed !== null && revealed.factId === fact.id && revealed.documentId === documentId;

  const choose = (factId: string | undefined) => {
    if (factId === undefined) return;
    stopFocusRetries();
    setRowRefusal(null);
    if (revealed?.factId !== factId) setRevealed(null);
    setSelectedId(factId);
    const sourcePage = facts.find((fact) => fact.id === factId)?.pageNumber;
    if (sourcePage != null && sourcePage > 0) onSelectPage(sourcePage);
    setMode('view');
    rowRefs.current.get(factId)?.scrollIntoView({ block: 'nearest' });
  };

  const moveBy = (step: number) => {
    // const order = region === 'cards' ? shown : grouped.order;
    // const order = region === 'cards' ? shown : sureOrder;
    const order = region === 'cards' ? shown : tableOrder;
    const index = order.findIndex((fact) => fact.id === selectedId);
    choose(order[Math.min(order.length - 1, Math.max(0, index + step))]?.id);
  };

  const focusRegion = () => (region === 'cards' ? cardsRef : listRef).current?.focus();
  // const settle = (factId: string) =>
  //   setReopened((current) => (current.has(factId) ? new Set([...current].filter((id) => id !== factId)) : current));
  // a decision closes the whole row it was on, so a line's other year doesn't stay open after Change
  const settle = (factId: string) => {
    const row = rowOf(factId);
    setReopened((current) => (row !== null ? settleRow(current, row) : current.has(factId) ? new Set([...current].filter((id) => id !== factId)) : current));
  };

  // After a decision the next undecided value is chosen, so a run of approvals needs only A.
  const chooseNextUndecided = (afterId: string, latest: PaneFact[]) => {
    const rows = paneRows(latest).listed;
    // const order = region === 'cards' ? shownCards(cardItems(checkCards(rows)), yesNoOpen) : groupFacts(rows).order;
    const order = region === 'cards' ? shownCards(cardItems(checkCards(rows)), yesNoOpen) : tableRows(rows, yearOf).flatMap((row) => row.facts);
    const start = order.findIndex((fact) => fact.id === afterId);
    const next = [...order.slice(start + 1), ...order.slice(0, Math.max(0, start))].find(
      (fact) => !isConfirmed(fact),
    );
    if (next !== undefined) choose(next.id);
  };

  const submit = async (
    body: Record<string, string | string[]>,
    onDone: (latest: PaneFact[], answer: RouteSuccess) => void,
  ) => {
    if (sending) return;
    const submittedFor = documentId;
    setSending(true);
    setMessage(null);
    try {
      let answer: RouteAnswer;
      try {
        answer = await sendReview(body);
      } catch {
        if (currentDocumentId.current === submittedFor) {
          setMessage({ text: 'Couldn’t save that. Check your connection, then try again.', isError: true });
        }
        return;
      }
      // An answer for a document the reviewer has left says nothing about the one on screen.
      if (currentDocumentId.current !== submittedFor) return;
      if (!answer.ok) {
        setMessage({ text: REFUSAL_WORDS[answer.code] ?? REFUSAL_WORDS.not_json, isError: true });
        if (answer.code === 'stale_pane' && documentId !== null) {
          // Show the values that landed since, so the next approve covers what the reviewer sees.
          await loadFacts(documentId)
            .then((latest) => {
              if (currentDocumentId.current === submittedFor) setLoad({ kind: 'ready', ...latest });
            })
            .catch(() => {
              if (currentDocumentId.current === submittedFor) {
                setMessage({ text: REFUSAL_WORDS.refresh_failed, isError: true });
              }
            });
        }
        return;
      }
      if (documentId === null) return;
      let latest: { facts: PaneFact[]; complete: boolean };
      try {
        latest = await loadFacts(documentId);
      } catch {
        // The decision is saved; the stale list goes away so nothing can be decided twice.
        if (currentDocumentId.current === submittedFor) setLoad({ kind: 'error', savedFirst: true });
        return;
      }
      if (currentDocumentId.current !== submittedFor) return;
      setLoad({ kind: 'ready', ...latest });
      onDone(latest.facts, answer);
    } finally {
      setSending(false);
    }
  };

  const approve = (target: PaneFact | null = selected) => {
    if (target === null || (isConfirmed(target) && target.status === 'APPROVED')) return;
    const { name } = paneTitle(target);
    void submit(approveBody(target, facts), (latest) => {
      settle(target.id);
      setMessage({ text: `Approved ${name}.`, isError: false });
      chooseNextUndecided(target.id, latest);
      focusRegion();
    });
  };

  const focusWhenMounted = (ref: { current: HTMLInputElement | null }) =>
    focusRetries.start(() => ref.current?.focus());

  const closeEditor = () => {
    stopFocusRetries();
    setMode('view');
    focusRegion();
  };

  const startEdit = (target: PaneFact | null = selected) => {
    if (target === null) return;
    heldEnter.current = false;
    setNewValue(editorStartValue(target));
    setMode('edit');
    focusWhenMounted(editInputRef);
  };

  const saveEdit = () => {
    if (selected === null) return;
    const outcome = editOutcome(newValue, selected);
    if (outcome !== 'changed') {
      if (editorAfterUnsent(outcome) === 'close') closeEditor();
      setMessage(
        outcome === 'unchanged'
          ? { text: NOTHING_CHANGED, isError: false }
          : { text: REFUSAL_WORDS.value_required, isError: true },
      );
      return;
    }
    const value = newValue.trim();
    const { name } = paneTitle(selected);
    void submit(editBody(selected, value), () => {
      settle(selected.id);
      setMode('view');
      setMessage({ text: `Saved ${name}.`, isError: false });
      focusRegion();
    });
  };

  const startReject = () => {
    if (selected === null || (isConfirmed(selected) && selected.status === 'REJECTED')) return;
    heldEnter.current = false;
    setRejectChoice(REJECT_REASONS[0]);
    setOtherReason('');
    setMode('reject');
    focusWhenMounted(firstReasonRef);
  };

  const confirmReject = () => {
    if (selected === null) return;
    const reason = rejectChoice === OTHER_REASON ? otherReason.trim() : rejectChoice;
    if (reason === '') {
      setMessage({ text: REFUSAL_WORDS.reason_required, isError: true });
      return;
    }
    rejectAs(selected, reason);
  };

  const rejectAs = (target: PaneFact, reason: string) => {
    const { name } = paneTitle(target);
    void submit(rejectBody(target, reason), (latest) => {
      settle(target.id);
      setMode('view');
      setMessage({ text: `Rejected ${name}.`, isError: false });
      chooseNextUndecided(target.id, latest);
      focusRegion();
    });
  };

  const cancelEditor = () => {
    closeEditor();
    setMessage(null);
  };

  const approveReady = () => {
    if (documentId === null || counts.ready === 0) return;
    void submit(approveReadyBody(documentId, facts), (latest, answer) => {
      const rows = bulkRowCounts(answer.decided.map((decided) => textOrNull(readField(decided, 'id')) ?? ''), latest);
      setMessage({ text: bulkMessage(rows.approved, rows.waiting), isError: false });
    });
  };

  const onEditorKeyDown = (event: { key: string; repeat: boolean }) => {
    heldEnter.current = event.key === 'Enter' && event.repeat;
    if (event.key === 'Escape') cancelEditor();
  };

  const onEditorSubmit = (send: () => void) => {
    if (heldEnter.current) {
      heldEnter.current = false;
      return;
    }
    send();
  };

  // the request 11-23: Mark all as No went with the questions' card; Approve all answers them
  /*
  // One edit to No per undecided line, through the same route as Fix. It stops at the first
  // failure, so the rest stay undecided and Try again marks only those.
  const markAllNo = async (lines: readonly PaneFact[]) => {
    if (sending || markingNo.current || documentId === null) return;
    const targets = markNoTargets(lines);
    if (targets.length === 0) return;
    const submittedFor = documentId;
    markingNo.current = true;
    setSending(true);
    setMessage(null);
    setMarkNoProblem(null);
    let marked = 0;
    let refusal: string | null | undefined;
    try {
      for (const target of targets) {
        setMarkProgress({ done: marked, total: targets.length });
        let answer: RouteAnswer;
        try {
          answer = await sendReview(editBody(target, NO_ANSWER));
        } catch {
          refusal = null;
          break;
        }
        if (currentDocumentId.current !== submittedFor) return;
        if (!answer.ok) {
          refusal = answer.code;
          break;
        }
        marked += 1;
      }
      let latest: { facts: PaneFact[]; complete: boolean };
      try {
        latest = await loadFacts(submittedFor);
      } catch {
        if (currentDocumentId.current === submittedFor) setLoad({ kind: 'error', savedFirst: marked > 0 });
        return;
      }
      if (currentDocumentId.current !== submittedFor) return;
      setLoad({ kind: 'ready', ...latest });
      if (refusal !== undefined) {
        setMarkNoProblem({ documentId: submittedFor, words: markNoProblemWords(marked, targets.length - marked, refusal) });
        return;
      }
      setMessage({ text: markNoDoneWords(marked), isError: false });
      focusRegion();
    } finally {
      markingNo.current = false;
      setSending(false);
      setMarkProgress(null);
    }
  };
  */
  // the request 11-23: a row is a line's one or two years, and each year is its own value. A row
  // with two still to decide sends one call per year, in turn, through the same pinned bodies.
  // const sendInTurn = async (bodies: readonly ReviewBody[], doneWords: string) => {
  // Approve all's parts come this way too; true only when every body was saved.
  const sendInTurn = async (bodies: readonly ReviewBody[], doneWords: string | ((decidedIds: string[], latest: PaneFact[]) => string)): Promise<boolean> => {
    if (sending || documentId === null || bodies.length === 0) return false;
    const submittedFor = documentId;
    setSending(true);
    setMessage(null);
    setRowRefusal(null);
    let sent = 0;
    let refusal: string | null | undefined;
    const decidedIds: string[] = [];
    try {
      for (const body of bodies) {
        let answer: RouteAnswer;
        try {
          answer = await sendReview(body);
        } catch {
          refusal = null;
          break;
        }
        if (currentDocumentId.current !== submittedFor) return false;
        if (!answer.ok) {
          refusal = answer.code;
          break;
        }
        sent += 1;
        decidedIds.push(...answer.decided.map((decided) => textOrNull(readField(decided, 'id')) ?? ''));
      }
      let latest: { facts: PaneFact[]; complete: boolean };
      try {
        latest = await loadFacts(submittedFor);
      } catch {
        if (currentDocumentId.current === submittedFor) setLoad({ kind: 'error', savedFirst: sent > 0 });
        return false;
      }
      if (currentDocumentId.current !== submittedFor) return false;
      setLoad({ kind: 'ready', ...latest });
      if (refusal !== undefined) {
        setMessage({ text: refusal === null ? CONNECTION_WORDS : (REFUSAL_WORDS[refusal] ?? REFUSAL_WORDS.not_json), isError: true });
        return false;
      }
      setMode('view');
      for (const id of decidedIds) settle(id);
      // setMessage({ text: doneWords, isError: false });
      setMessage({ text: typeof doneWords === 'string' ? doneWords : doneWords(decidedIds, latest.facts), isError: false });
      focusRegion();
      return true;
    } finally {
      setSending(false);
    }
  };

  const rowOf = (factId: string | null) => answerTable.find((row) => row.facts.some((fact) => fact.id === factId)) ?? null;

  const approveRow = (row: AnswerRow<PaneFact> | null) => {
    // const open = row === null ? [] : undecidedFacts(row);
    // #1220: a year with no amount read is never approved; it waits for Fix or a resolve
    // const undecided = row === null ? [] : undecidedFacts(row);
    const undecided = row === null ? [] : openFacts(row, reopened);
    const open = undecided.filter((fact) => !approvesNothing(fact));
    if (row === null || undecided.length === 0) return;
    if (open.length === 0) {
      // setMessage({ text: REFUSAL_WORDS.no_value, isError: true });
      setMessage(null);
      // setRowRefusal({ rowId: row.id, text: REFUSAL_WORDS.no_value });
      setRowRefusal((current) => ({ rowId: row.id, text: REFUSAL_WORDS.no_value, press: (current?.press ?? 0) + 1 }));
      return;
    }
    // if (open.length === 1) {
    //   choose(open[0].id);
    //   approve(open[0]);
    //   return;
    // }
    // void sendInTurn(open.map((fact) => approveBody(fact, facts)), `Approved ${paneTitle(row.facts[0]).name}.`);
    // a row opened again with Change sends only its years not approved already
    const toApprove = yearsToApprove(open);
    if (toApprove.length === 0) {
      // every year was approved before Change: it stays approved, nothing to send
      setReopened((current) => settleRow(current, row));
      setMessage({ text: `Approved ${paneTitle(row.facts[0]).name}.`, isError: false });
      focusRegion();
      return;
    }
    if (toApprove.length === 1) {
      choose(toApprove[0].id);
      approve(toApprove[0]);
      return;
    }
    void sendInTurn(toApprove.map((fact) => approveBody(fact, facts)), `Approved ${paneTitle(row.facts[0]).name}.`);
  };

  const fixRow = (row: AnswerRow<PaneFact> | null) => {
    // const open = row === null ? [] : undecidedFacts(row);
    const open = row === null ? [] : openFacts(row, reopened);
    if (row === null || open.length === 0) return;
    setRegion('list');
    if (open.length === 1) {
      choose(open[0].id);
      startEdit(open[0]);
      return;
    }
    choose(row.id);
    heldEnter.current = false;
    setYearDrafts(Object.fromEntries(open.map((fact) => [fact.id, editorStartValue(fact)])));
    setMode('edit');
    focusWhenMounted(editInputRef);
  };

  // Change on a decided row: the row opens again, with Approve and Fix where Change was. The new
  // decision goes through the same request as a first one; the server takes it as any other.
  const changeRow = (row: AnswerRow<PaneFact>) => {
    choose(row.id);
    setReopened((current) => reopenRow(current, row));
    setMessage(null);
    listRef.current?.focus();
  };

  // only the years whose value changed are sent; a year left as read stays undecided
  const saveYears = (row: AnswerRow<PaneFact>) => {
    // const open = undecidedFacts(row);
    const open = openFacts(row, reopened);
    const outcomes = open.map((fact) => ({ fact, outcome: editOutcome(yearDrafts[fact.id] ?? '', fact) }));
    const changed = outcomes.filter((item) => item.outcome === 'changed').map((item) => item.fact);
    if (changed.length === 0) {
      setMessage(outcomes.some((item) => item.outcome === 'empty') ? { text: REFUSAL_WORDS.value_required, isError: true } : { text: NOTHING_CHANGED_IN_ROW, isError: false });
      return;
    }
    void sendInTurn(changed.map((fact) => editBody(fact, (yearDrafts[fact.id] ?? '').trim())), `Saved ${paneTitle(row.facts[0]).name}.`);
  };

  // A value the page doesn't print is rejected as not on it, every year still open, so neither
  // Approve all nor the client's page ever takes it as read.
  const notOnPage = (row: AnswerRow<PaneFact>) => {
    // const open = undecidedFacts(row);
    const open = openFacts(row, reopened);
    // if (open.length === 1) rejectAs(open[0], NOT_ON_PAGE_REASON);
    // else void sendInTurn(open.map((fact) => rejectBody(fact, NOT_ON_PAGE_REASON)), `${NOT_ON_PAGE_ROW_WORDS}: ${paneTitle(row.facts[0]).name}.`);
    const bodies = open.flatMap((fact) => notOnPageBodies(fact, facts));
    if (bodies.length === 1) rejectAs(open[0], NOT_ON_PAGE_REASON);
    else void sendInTurn(bodies, `${NOT_ON_PAGE_ROW_WORDS}: ${paneTitle(row.facts[0]).name}.`);
  };

  // #1220: a row with no amount is settled as a line reference or as blank on the page, each a reject
  // with its own fixed reason, every open year and its same-amount copies with it.
  // const resolveRow = (row: AnswerRow<PaneFact>, reason: string, words: string) =>
  //   void sendInTurn(undecidedFacts(row).flatMap((fact) => resolveBodies(fact, facts, reason)), `${words}: ${paneTitle(row.facts[0]).name}.`);
  // a year with an amount read is left for its own Approve or Fix
  // const resolveRow = (row: AnswerRow<PaneFact>, reason: string, words: string) =>
  //   void sendInTurn(resolveTargets(undecidedFacts(row)).flatMap((fact) => resolveBodies(fact, facts, reason)), `${words}: ${paneTitle(row.facts[0]).name}.`);
  const resolveRow = (row: AnswerRow<PaneFact>, reason: string, words: string) =>
    void sendInTurn(resolveTargets(openFacts(row, reopened)).flatMap((fact) => resolveBodies(fact, facts, reason)), `${words}: ${paneTitle(row.facts[0]).name}.`);

  // One press seals every row still to decide, held ones too, through the route's own check of the
  // set. A failure keeps the button, now Retry, beside its words.
  const approveAll = async () => {
    // if (documentId === null || bulk.length === 0 || sending) return;
    if (documentId === null || bulk.length === 0 || sending || tooMany) return;
    setRowRefusal(null);
    const submittedFor = documentId;
    let saved = false;
    setApproveAllFailed(false);
    const parts = approveAllBodies(documentId, facts);
    if (parts.length > 1) {
      // over the route's cap: the parts in turn; a refusal stops them and reloads what was saved
      saved = await sendInTurn(parts, (decidedIds, latest) => {
        const rows = bulkRowCounts(decidedIds, latest);
        // return approveAllDoneWords(rows.approved, rows.waiting);
        return approveAllDoneWords(rows.approved, rows.waiting - rows.skipped, rows.skipped);
      });
      if (currentDocumentId.current === submittedFor) setApproveAllFailed(!saved);
      return;
    }
    await submit(approveAllBody(documentId, facts), (latest, answer) => {
      saved = true;
      const rows = bulkRowCounts(answer.decided.map((decided) => textOrNull(readField(decided, 'id')) ?? ''), latest);
      // setMessage({ text: approveAllDoneWords(rows.approved, rows.waiting), isError: false });
      setMessage({ text: approveAllDoneWords(rows.approved, rows.waiting - rows.skipped, rows.skipped), isError: false });
    });
    if (currentDocumentId.current === submittedFor) setApproveAllFailed(!saved);
  };

  // Only the list and the action row listen, so letters typed in the editors are never taken as keys.
  const onPaneKeyDown = (
    event: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; repeat: boolean },
    from: string,
    keyCard: PaneFact | null = null,
  ) => {
    const action = paneKeyAction({ ...event, targetTag: from, targetEditable: false, editorOpen: mode !== 'view' });
    // the request 11-23: every row has Approve and Fix again, so A and E work on the table
    // if (region === 'list' && action !== 'next' && action !== 'previous') return;
    let target = selected;
    if (region === 'cards' && action !== null && action !== 'close') {
      const targetId = cardKeyTarget(keyCard?.id ?? null, selectedId, shown.map((fact) => fact.id));
      // a key on the cards never decides a row the reviewer can't see there
      if (targetId === null) {
        choose(shown[0]?.id);
        return;
      }
      target = cards.find((fact) => fact.id === targetId) ?? null;
      if (targetId !== selectedId && action !== 'next' && action !== 'previous') choose(targetId);
    }
    if (action === 'close') cancelEditor();
    else if (action === 'next') moveBy(1);
    else if (action === 'previous') moveBy(-1);
    // else if (action === 'approve') approve(target);
    // else if (action === 'edit') startEdit(target);
    else if (action === 'approve') (region === 'list' ? approveRow(rowOf(selectedId)) : approve(target));
    else if (action === 'edit') (region === 'list' ? fixRow(rowOf(selectedId)) : startEdit(target));
    // on a card, Fix holds "It isn't on the page", so R opens it too; the table has no Reject, so R fixes
    else if (action === 'reject') (region === 'cards' ? startEdit(target) : region === 'list' ? fixRow(rowOf(selectedId)) : startReject());
  };

  if (documentId === null) {
    return <div style={styles.container}><p style={styles.muted}>Open a document to review its values.</p></div>;
  }

  if (load.kind === 'loading') {
    return (
      <div style={styles.container} aria-busy="true">
        <div style={styles.header}>
          <div>
            <h2 style={styles.title}>Values</h2>
            <p style={styles.subline}>Loading…</p>
          </div>
        </div>
        <div style={styles.skeletonList}>
          {[0, 1, 2, 3, 4].map((row) => (
            <div key={row} style={styles.skeletonRow} />
          ))}
        </div>
      </div>
    );
  }

  if (load.kind === 'error') {
    return (
      <div style={styles.container}>
        <h2 style={styles.title}>Values</h2>
        <div role="alert" style={styles.errorBox}>
          <p style={styles.errorText}>
            {load.savedFirst
              ? 'Saved. Couldn’t refresh the list. Reload the page.'
              : 'Couldn’t load this document’s values. Check your connection, then try again.'}
          </p>
          <button type="button" style={styles.button} onClick={() => { setLoad({ kind: 'loading' }); void refresh(); }}>
            Try again
          </button>
        </div>
      </div>
    );
  }

  if (facts.length === 0) {
    return (
      <div style={styles.container}>
        <h2 style={styles.title}>Values</h2>
        <p style={styles.muted}>{noValuesLine(reading)}</p>
        <div>
          <button type="button" style={styles.button} onClick={() => void refresh()}>
            Check again
          </button>
        </div>
      </div>
    );
  }

  // the request 11-22: a sure answer carries no tag; kept for un-commenting
  /*
  const statusTag = (fact: PaneFact) =>
    isHeld(fact) && !isConfirmed(fact) ? (
      <span style={pillStyle(look.status.needsReview)}>{NEEDS_REVIEW_WORDS}</span>
    ) : isConfirmed(fact) ? (
      <span style={pillStyle(STATUS_TONES[fact.status] ?? 'neutral')}>{STATUS_WORDS[fact.status] ?? fact.status}</span>
    ) : null;

  */
  // the request 11-22: the sure answers' row with its pencil and details, replaced by renderSureRow
  /*
  // the amount cell turns into the editor, as in a spreadsheet; the check mark saves
  const renderInlineEdit = (fact: PaneFact, name: string) => (
    <form
      role="gridcell"
      data-answers-editing
      style={styles.inlineForm}
      onSubmit={() => onEditorSubmit(saveEdit)}
      // the row picks itself on a click, which ends the edit; Enter makes a click on the check mark,
      // so a click here must never reach the row, or the field closes before its save is sent
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        onEditorKeyDown(event);
      }}
    >
      <label htmlFor="facts-review-new-value" style={styles.messageEmpty}>{`New value for ${name}`}</label>
      <input
        id="facts-review-new-value"
        ref={editInputRef}
        onFocus={stopFocusRetries}
        type="text"
        value={newValue}
        maxLength={500}
        onChange={(event) => setNewValue(event.target.value)}
        style={{ ...styles.input, ...styles.inlineInput }}
      />
      <Button type="submit" variant="solid" color="accent" size="sm" aria-label="Save" startIcon={<IconCheck size={16} aria-hidden />} disabled={sending} onFocus={stopFocusRetries} />
      <Button variant="ghost" size="sm" aria-label="Cancel" startIcon={<IconX size={16} aria-hidden />} onFocus={stopFocusRetries} onClick={cancelEditor} />
    </form>
  );

  const renderRow = (fact: PaneFact) => {
    const { name, line } = paneTitle(fact);
    const tags = tagWords([rowYearTag(fact, showRowYears, readYear), pageTag(fact)]);
    const isSelected = fact.id === selectedId;
    const alsoOn = alsoOnWords(foldedUnder.get(fact.id) ?? []);
    const editing = isSelected && mode === 'edit' && region === 'list';
    return (
      <Fragment key={fact.id}>
        <div
          id={`fact-${fact.id}`}
          role="row"
          aria-selected={isSelected}
          data-answers-row
          ref={(element) => {
            if (element) rowRefs.current.set(fact.id, element);
            else rowRefs.current.delete(fact.id);
          }}
          onClick={() => {
            choose(fact.id);
            listRef.current?.focus();
          }}
          style={{
            ...styles.row,
            ...(isSelected ? styles.rowSelected : {}),
            ...(isSelected && listFocused ? styles.rowFocused : {}),
          }}
        >
          <span role="gridcell" data-cell="line" style={styles.rowCode}>{line ?? ''}</span>
          <span role="gridcell" data-cell="name" style={styles.rowName}>
            {name}
            {tags !== null && <span style={styles.rowLine}>{tags}</span>}
            {alsoOn !== null && <span style={styles.rowHold}>{alsoOn}</span>}
          </span>
          {editing ? (
            renderInlineEdit(fact, name)
          ) : (
            <>
              <span role="gridcell" data-cell="amount" style={styles.rowValue}>{displayFieldValue(fact, isRevealed(fact))}</span>
              <span role="gridcell" data-cell="status">{statusTag(fact)}</span>
              <span role="gridcell" data-cell="edit">
                {listActions(fact).decide && (
                  // E or Enter on the row edits it from the keys, so the pencil stays out of the Tab order
                  <Button
                    variant="ghost"
                    size="sm"
                    tabIndex={-1}
                    aria-label={`Edit ${name}`}
                    startIcon={<IconPencil size={16} aria-hidden />}
                    disabled={sending}
                    onClick={(event) => {
                      event.stopPropagation();
                      setRegion('list');
                      choose(fact.id);
                      startEdit(fact);
                    }}
                  />
                )}
              </span>
            </>
          )}
        </div>
        {isSelected && renderDetail()}
      </Fragment>
    );
  };

  */
  // the request 11-23: replaced by renderTableRow, one table for every answer
  /*
  // a sure answer: its code, its name and its value, nothing more. A click picks it, and the page on
  // the left moves to it; nothing else on the screen moves.
  const renderSureRow = (row: AnswerRow<PaneFact>) => {
    const { name, line } = paneTitle(row.facts[0]);
    const isSelected = row.facts.some((fact) => fact.id === selectedId);
    return (
      <div
        key={row.id}
        id={`fact-${row.id}`}
        role="row"
        aria-selected={isSelected}
        data-answers-row
        ref={(element) => {
          if (element) rowRefs.current.set(row.id, element);
          else rowRefs.current.delete(row.id);
        }}
        onClick={() => {
          choose(row.id);
          listRef.current?.focus();
        }}
        style={{
          ...styles.row,
          ...(isSelected ? styles.rowSelected : {}),
          ...(isSelected && listFocused ? styles.rowFocused : {}),
        }}
      >
        <span role="gridcell" data-cell="line" style={styles.rowCode}>{line ?? ''}</span>
        <span role="gridcell" data-cell="name" style={styles.rowName}>{name}</span>
        <span role="gridcell" data-cell="amount" style={styles.rowValue}>{yearValueWords(row.facts, yearOf, valueOf, linesWithYears.has(row.facts[0].fieldName))}</span>
      </div>
    );
  };
  */
  // The inline Fix: the amount cell turns into the field (one per year still to decide), the actions
  // cell holds Save and Cancel. A SIN's field opens empty. Keys stay here, so typing never moves the table.
  const renderRowFix = (row: AnswerRow<PaneFact>, name: string) => {
    // const open = undecidedFacts(row);
    const open = openFacts(row, reopened);
    const years = open.length > 1;
    // #1220: a held row, or one with no amount read, can also be settled without typing one
    const resolvable = rowNeedsCheck(row) || open.some(approvesNothing);
    const mixed = open.some(approvesNothing) && open.some((fact) => !approvesNothing(fact));
    return (
      <form
        style={styles.rowForm}
        data-answers-editing
        aria-label={`Fix ${name}`}
        onSubmit={() => onEditorSubmit(() => (years ? saveYears(row) : saveEdit()))}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          event.stopPropagation();
          onEditorKeyDown(event);
        }}
      >
        <span role="gridcell" data-cell="amount" style={styles.rowFixFields}>
          {(years ? open : [selected ?? open[0]]).map((fact, index) => {
            const year = years ? yearOf(fact) : null;
            const inputId = `facts-review-fix-${fact.id}`;
            return (
              <span key={fact.id} style={styles.rowFixField}>
                <label htmlFor={inputId} style={year === null ? styles.messageEmpty : styles.rowFixYear}>{year ?? `New value for ${name}`}</label>
                <input
                  id={inputId}
                  ref={index === 0 ? editInputRef : undefined}
                  onFocus={stopFocusRetries}
                  type="text"
                  value={years ? (yearDrafts[fact.id] ?? '') : newValue}
                  maxLength={500}
                  onChange={(event) => {
                    const typed = event.target.value;
                    if (years) setYearDrafts((current) => ({ ...current, [fact.id]: typed }));
                    else setNewValue(typed);
                  }}
                  style={{ ...styles.input, ...styles.inlineInput, ...styles.rowFixInput }}
                />
              </span>
            );
          })}
        </span>
        <span role="gridcell" data-cell="actions" style={styles.rowActions}>
          <Button type="submit" variant="solid" color="accent" size="sm" disabled={sending} onFocus={stopFocusRetries}>Save</Button>
          <Button variant="outline" size="sm" style={styles.edge} onFocus={stopFocusRetries} onClick={cancelEditor}>Cancel</Button>
        </span>
        {/* ticket 1228: the ways to settle a row get a line of their own under it, so no label is cut short */}
        <span role="gridcell" data-cell="resolve" style={styles.rowResolve}>
          <Button variant="outline" size="sm" style={styles.edge} disabled={sending} onFocus={stopFocusRetries} onClick={() => notOnPage(row)}>It isn’t on the page</Button>
          {resolvable && (
            <>
              <Button variant="outline" size="sm" style={styles.edge} disabled={sending} onFocus={stopFocusRetries} onClick={() => resolveRow(row, LINE_REFERENCE_REASON, LINE_REFERENCE_ROW_WORDS)}>It’s a line reference</Button>
              <Button variant="outline" size="sm" style={styles.edge} disabled={sending} onFocus={stopFocusRetries} onClick={() => resolveRow(row, BLANK_ON_PAGE_REASON, BLANK_ON_PAGE_ROW_WORDS)}>It’s blank on the page</Button>
              <span style={styles.resolveHint}>{resolveHintWords(mixed)}</span>
            </>
          )}
        </span>
      </form>
    );
  };

  // One answer: its code, its printed name, its amount (a line's two years in one cell), then Approve
  // and Fix, or what was decided. A click picks it and the page on the left moves to it, nothing else.
  const renderTableRow = (row: AnswerRow<PaneFact>) => {
    const { line } = paneTitle(row.facts[0]);
    const name = withoutFormName(paneTitle(row.facts[0]).name, formName);
    const isSelected = row.facts.some((fact) => fact.id === selectedId);
    // const open = undecidedFacts(row);
    const open = openFacts(row, reopened);
    const check = rowNeedsCheck(row);
    const holdWords = check ? [...new Set(row.facts.map((fact) => (fact.holdReason ?? '').trim()).filter((words) => words !== ''))].join(' ') : '';
    const fixing = isSelected && mode === 'edit' && region === 'list' && open.length > 0;
    return (
      <div
        key={row.id}
        id={`fact-${row.id}`}
        role="row"
        aria-selected={isSelected}
        data-answers-row
        ref={(element) => {
          if (element) rowRefs.current.set(row.id, element);
          else rowRefs.current.delete(row.id);
        }}
        onClick={() => {
          choose(row.id);
          listRef.current?.focus();
        }}
        style={{
          ...styles.row,
          ...(isSelected ? styles.rowSelected : {}),
          ...(isSelected && listFocused ? styles.rowFocused : {}),
        }}
      >
        <span role="gridcell" data-cell="line" style={styles.rowCode}>{line ?? ''}</span>
        <span role="gridcell" data-cell="name" style={styles.rowName}>
          <span style={styles.rowNameLine}>
            {name}
            {check && <span style={pillStyle(look.status.needsReview)}>{CHECK_PILL_WORDS}</span>}
          </span>
          {holdWords !== '' && <span style={styles.rowHold}>{holdWords}</span>}
          {/* {rowRefusal?.rowId === row.id && <span role="alert" style={styles.rowRefusal}>{rowRefusal.text}</span>} */}
          {rowRefusal?.rowId === row.id && <span key={rowRefusal.press} role="alert" style={styles.rowRefusal}>{rowRefusal.text}</span>}
        </span>
        {fixing ? (
          renderRowFix(row, name)
        ) : (
          <>
            <span role="gridcell" data-cell="amount" style={styles.rowValue}>{yearValueWords(row.facts, yearOf, valueOf, linesWithYears.has(row.facts[0].fieldName))}</span>
            <span role="gridcell" data-cell="actions" style={styles.rowActions} onKeyDown={(event) => event.stopPropagation()}>
              {open.length > 0 ? (
                <>
                  {/* ticket 1220: with no amount read there is nothing to approve; Fix holds the ways to settle it */}
                  {open.some((fact) => !approvesNothing(fact)) && (
                    <Button variant="outline" size="sm" style={styles.edge} disabled={sending} onClick={(event) => { event.stopPropagation(); approveRow(row); }}>
                      Approve
                    </Button>
                  )}
                  <Button variant="outline" size="sm" style={styles.edge} disabled={sending} onClick={(event) => { event.stopPropagation(); fixRow(row); }}>
                    Fix
                  </Button>
                  {/* ticket 1228: with no Approve, Fix starts where Approve did; an unseen spacer as wide as Approve keeps the space */}
                  {!open.some((fact) => !approvesNothing(fact)) && <span aria-hidden data-approve-spacer style={styles.approveSpacer}>Approve</span>}
                </>
              ) : (
                // <span style={styles.decidedWords}><IconCheck size={16} aria-hidden /> {rowDecidedWords(row.facts)}</span>
                // walkthrough 11-25: what was decided, then Change, which opens the row again for Approve and Fix
                <>
                  <span style={styles.decidedWords}><IconCheck size={16} aria-hidden /> {rowDecidedWords(row.facts)}</span>
                  {/* CR-2 P2 on PR 1262: no Change while a copy on another page holds the old decision */}
                  {canChange(row, foldedUnder) && (
                    <Button variant="outline" size="sm" style={styles.edge} disabled={sending} aria-label={`${CHANGE_WORDS} ${name}`} onClick={(event) => { event.stopPropagation(); changeRow(row); }}>
                      {CHANGE_WORDS}
                    </Button>
                  )}
                </>
              )}
            </span>
          </>
        )}
      </div>
    );
  };
  // const selectedSureRow = sureRows.find((row) => row.facts.some((fact) => fact.id === selectedId))?.id ?? null;
  const selectedRow = rowOf(selectedId)?.id ?? null;

  // const selectedTitle = selected === null ? null : paneTitle(selected);
  // const fixingCard = mode === 'edit' && region === 'cards';
  // const selectedActions = selected === null ? null : listActions(selected);
  // the request 11-22: Go to its card lived in the sure answers' details
  /*
  // the card may be scrolled out of view; focus on it makes it the one the keys decide. A disabled
  // button can't take focus, so with none enabled (while a save is sending) the card itself takes it.
  const focusCard = (factId: string): boolean => {
    const card = Array.from(cardsRef.current?.querySelectorAll<HTMLElement>('[data-card-id]') ?? []).find((element) => element.dataset.cardId === factId);
    card?.scrollIntoView({ block: 'center' });
    (card?.querySelector<HTMLElement>('button:not(:disabled)') ?? card)?.focus();
    return card !== undefined;
  };
  // a folded question's card is drawn only once its group opens, so focus waits for it
  const goToCard = (factId: string) => {
    if (!yesNoOpen && cards.some((fact) => fact.id === factId && isYesNoHold(fact))) {
      setYesNoOpen(true);
      focusRetries.start(() => { if (focusCard(factId)) stopFocusRetries(); });
      return;
    }
    focusCard(factId);
  };
  */
  // with nothing left to approve, the next step holds the one filled button
  // const restIsPrimary = !fixingCard && counts.ready > 0;

  // const openPage = (fact: PaneFact) => {
  //   choose(fact.id);
  //   reviewPage.showPage(() => cardsRef.current?.focus());
  // };

  // the request 11-22: no small picture of the line on a card
  /*
  const renderCrop = (fact: PaneFact, name: string, crop: LineCrop | null) => {
    const url = crop === null || fact.pageNumber === null ? undefined : reviewPage.pageImageUrl(fact.pageNumber);
    if (crop === null || url === undefined) return null;
    return (
      <div style={styles.crop}>
        <img
          src={url}
          alt={`${name}, as printed on page ${fact.pageNumber}`}
          style={{ ...styles.cropImage, width: `${100 / crop.span}%`, left: `${(-crop.left / crop.span) * 100}%`, transform: `translateY(-${crop.centre * 100}%)` }}
        />
      </div>
    );
  };

  */
  // the request 11-23: a card's Fix form went with the cards; the row's own Fix replaces it
  /*
  const renderFixForm = (fact: PaneFact) => (
    <form style={styles.form} onSubmit={() => onEditorSubmit(saveEdit)} onKeyDown={onEditorKeyDown}>
      <label htmlFor="facts-review-new-value" style={styles.label}>{fixLabel(fact)}</label>
      <input
        id="facts-review-new-value"
        ref={editInputRef}
        onFocus={stopFocusRetries}
        type="text"
        value={newValue}
        maxLength={500}
        onChange={(event) => setNewValue(event.target.value)}
        style={styles.input}
      />
      <div style={styles.actions}>
        <Button type="submit" variant="solid" color="accent" disabled={sending} onFocus={stopFocusRetries}>Save</Button>
        <Button variant="outline" style={styles.edge} disabled={sending || (isConfirmed(fact) && fact.status === 'REJECTED')} onFocus={stopFocusRetries} onClick={() => rejectAs(fact, NOT_ON_PAGE_REASON)}>
          It isn’t on the page
        </Button>
        <Button variant="outline" style={styles.edge} onFocus={stopFocusRetries} onClick={cancelEditor}>Cancel</Button>
      </div>
    </form>
  );
  */

  // the request 11-23: no cards; every answer is a row of the one table
  /*
  const renderCard = (fact: PaneFact) => {
    const { name, line } = paneTitle(fact);
    // the request 11-22: a card shows the code, the name and the value, then its question
    // const tag = lineTag(fact.fieldName);
    // const where = tagWords([tag, pageTag(fact), fact.pageNumber === null ? null : `page ${fact.pageNumber}`]) ?? '';
    const cardLabel = twins.has(fact.id) ? `${name}, ${CLIENT_PAGE_WORDS.toLowerCase()}` : name;
    // const value = displayFieldValue(fact, isRevealed(fact));
    const value = yearValueWords([fact], yearOf, valueOf, linesWithYears.has(fact.fieldName));
    const decided = reopened.has(fact.id) ? null : lineDecidedWords(fact);
    const isSelected = fact.id === selectedId;
    // const crop = lineCrop(fact);
    return (
      <Card.Root key={fact.id} fullWidth style={{ ...styles.card, ...(isSelected && cardsFocused ? styles.cardSelected : {}) }} render={<article aria-label={cardLabel} data-review-card onFocus={() => { if (fact.id !== selectedId) choose(fact.id); }} data-card-id={fact.id} tabIndex={-1} />}>
        <Card.Content style={styles.cardBody}>
          <div style={styles.cardHead}>
            <span style={styles.cardCode}>{line ?? ''}</span>
            <span style={{ ...styles.rowName, flex: '1 1 auto', padding: 0 }}>
              <span style={styles.cardName}>{name}</span>
  */
              {/* {where !== '' && <span style={styles.rowLine}>{where}</span>} */}
  /*
            </span>
            <span style={styles.cardValue}>{value}</span>
          </div>
  */
          {/* request 11-22: no small picture of the line; the page on the left is the picture
          {decided === null && renderCrop(fact, name, crop)} */}
  /*
          {decided === null && <p style={styles.holdNote}>{fact.holdReason}</p>}
          {decided !== null ? (
            <div style={styles.decided}>
              <span style={styles.decidedWords}><IconCheck size={16} aria-hidden /> {decided}</span>
              <Button variant="outline" size="sm" style={styles.edge} disabled={sending} onClick={() => { choose(fact.id); setReopened((current) => new Set([...current, fact.id])); }}>
                Change
              </Button>
            </div>
          ) : fixingCard && isSelected ? (
            renderFixForm(fact)
          ) : (
            <div
              style={styles.actions}
              onKeyDown={(event) => {
                event.stopPropagation();
                onPaneKeyDown(event, 'BUTTON', fact);
              }}
            >
              <Button variant="outline" style={styles.edge} disabled={sending || (isConfirmed(fact) && fact.status === 'APPROVED')} onClick={() => { choose(fact.id); approve(fact); }}>
                Right
              </Button>
              <Button variant="outline" style={styles.edge} disabled={sending} onClick={() => { choose(fact.id); startEdit(fact); }}>
                Fix
              </Button>
              {cardShowsPage(fact) && (
                <Button variant="outline" style={styles.edge} data-review-show-page onClick={() => openPage(fact)}>
                  Show page
                </Button>
              )}
            </div>
          )}
        </Card.Content>
      </Card.Root>
    );
  };
  */

  // the request 11-23: the yes or no questions are rows of the one table
  /*
  // The questions' own card holds the count and the one Mark all as No; their line cards follow it,
  // never inside it, and only while it is open.
  const renderYesNoGroup = (lines: PaneFact[]) => {
    const left = markNoTargets(lines).length;
    const problem = markNoProblem !== null && markNoProblem.documentId === documentId ? markNoProblem : null;
    return (
      <Fragment key="yes-no-group">
        <Card.Root fullWidth style={styles.card} render={<section aria-labelledby="yes-no-title" data-review-card data-yes-no-group />}>
          <Card.Content style={styles.cardBody}>
            <span style={styles.rowName}>
              <span id="yes-no-title" style={styles.cardName}>{YES_NO_TITLE}</span>
              <span style={styles.rowLine}>{yesNoCountWords(lines)}</span>
            </span>
            {markProgress !== null ? (
              <p aria-live="polite" style={styles.holdNote}>{markNoProgressWords(markProgress)}</p>
            ) : (
              left > 0 && <p style={styles.holdNote}>{YES_NO_NOTE}</p>
            )}
            {problem !== null && <p role="alert" style={styles.errorText}>{problem.words}</p>}
            <div style={styles.actions} data-yes-no-actions onKeyDown={(event) => event.stopPropagation()}>
              {left > 0 ? (
                <Button variant="outline" style={styles.edge} aria-busy={markProgress !== null}
                  disabled={sending}
                  onClick={() => void markAllNo(lines)}
                >
                  {markNoButtonWords(problem !== null)}
                </Button>
              ) : (
                <span style={styles.decidedWords}><IconCheck size={16} aria-hidden /> All answered</span>
              )}
              <Button variant="outline" style={styles.edge}
                aria-expanded={yesNoOpen}
                aria-controls="yes-no-lines"
                onClick={() => setYesNoOpen((open) => !open)}
              >
                {yesNoToggleWords(yesNoOpen, lines.length)}
              </Button>
            </div>
          </Card.Content>
        </Card.Root>
  */
        {/* an inline display would beat hidden, so the folded wrapper carries no style */}
  /*
        <div id="yes-no-lines" role="group" aria-label={YES_NO_TITLE} hidden={!yesNoOpen} style={yesNoOpen ? styles.cards : undefined}>
          {yesNoOpen && lines.map(renderCard)}
        </div>
      </Fragment>
    );
  };
  */
  // the request 11-22: a sure answer opens no details; un-comment with renderRow
  /*
  // The opened row unfolds under itself: why it was held, where it was read, its history, and the
  // row's own Approve and Reject. Keys inside stay here, so Enter on a button never also edits the row.
  // an answer with a card says why it was held on its card, so its row says it only when there is no card
  const renderDetail = () =>
    selected === null || selectedTitle === null ? null : (
      <div role="row" data-answers-detail>
        <section role="gridcell" aria-colspan={5} style={styles.detail} aria-label={`${selectedTitle.name}, details`} onKeyDown={(event) => event.stopPropagation()}>
          <p style={styles.detailMeta}>
            {isSinFact(selected.fieldName) && factValue(selected) !== '' && (
              <button
                type="button"
                style={styles.button}
                onFocus={stopFocusRetries}
                onClick={() =>
                  setRevealed(
                    isRevealed(selected) || documentId === null ? null : { documentId, factId: selected.id },
                  )
                }
              >
                {isRevealed(selected) ? 'Hide' : 'Show'}
              </button>
            )}
            {selected.pageNumber !== null && <span>Page {selected.pageNumber}</span>}
            <span>{factYearLine(selected, readYear, taxYearRowExists)}</span>
            {(selected.status === 'EDITED' || (mode === 'edit' && region === 'list')) && <span>{readAsLine(selected, isRevealed(selected))}</span>}
            {selected.status === 'REJECTED' && selected.rejectReason !== null && (
              <span>Why: {selected.rejectReason}</span>
            )}
          </p>
          {isHeld(selected) && !isConfirmed(selected) && selectedActions?.decide === true && <p style={styles.holdNote}>{selected.holdReason}</p>}
          {selectedFolded.length > 0 && (
            <ul style={styles.history}>
              {selectedFolded.map((copy) => (
                <li key={copy.fact.id}>{evidenceLine(copy, supportingForm(copy.fact.fieldName), factValue(copy.fact))}</li>
              ))}
            </ul>
          )}

          {(mode === 'view' || region !== 'list') && selectedActions !== null && !selectedActions.decide && (
            <p style={styles.muted}>{ON_CARD_WORDS}</p>
          )}
          {(mode === 'view' || region !== 'list') && selectedActions !== null && (
            <div style={styles.actions} onKeyDown={(event) => onPaneKeyDown(event, 'BUTTON')}>
              {!selectedActions.decide ? (
                <button type="button" style={styles.button} onClick={() => goToCard(selected.id)}>
                  Go to its card
                </button>
              ) : (
                <>
                  <button type="button" style={withDisabled(styles.button, sending || (isConfirmed(selected) && selected.status === 'APPROVED'))} disabled={sending || (isConfirmed(selected) && selected.status === 'APPROVED')} onClick={() => approve()}>
                    Approve
                  </button>
                  <button type="button" style={withDisabled(styles.button, sending || (isConfirmed(selected) && selected.status === 'REJECTED'))} disabled={sending || (isConfirmed(selected) && selected.status === 'REJECTED')} onClick={startReject}>
                    Reject
                  </button>
                </>
              )}
              {selectedActions.showPage && (
                <button type="button" data-review-show-page style={styles.button} onClick={() => reviewPage.showPage(() => listRef.current?.focus())}>
                  Show page
                </button>
              )}
            </div>
          )}

          {mode === 'reject' && region === 'list' && (
            <form
              style={styles.form}
              onSubmit={() => onEditorSubmit(confirmReject)}
              onKeyDown={onEditorKeyDown}
            >
              <fieldset style={styles.fieldset}>
                <legend style={styles.label}>Why reject it?</legend>
                {[...REJECT_REASONS, OTHER_REASON].map((reason, index) => (
                  <label key={reason} style={styles.radioRow}>
                    <input
                      ref={index === 0 ? firstReasonRef : undefined}
                      onFocus={stopFocusRetries}
                      type="radio"
                      name="facts-review-reason"
                      value={reason}
                      checked={rejectChoice === reason}
                      onChange={() => setRejectChoice(reason)}
                      style={styles.radio}
                    />
                    {reason}
                  </label>
                ))}
                {rejectChoice === OTHER_REASON && (
                  <>
                    <label htmlFor="facts-review-other" style={styles.label}>Say why</label>
                    <input
                      id="facts-review-other"
                      type="text"
                      value={otherReason}
                      maxLength={500}
                      onChange={(event) => setOtherReason(event.target.value)}
                      style={styles.input}
                    />
                  </>
                )}
              </fieldset>
              <div style={styles.actions}>
                <button type="submit" style={withDisabled(styles.button, sending)} disabled={sending} onFocus={stopFocusRetries}>Reject</button>
                <button type="button" style={styles.button} onFocus={stopFocusRetries} onClick={cancelEditor}>Cancel</button>
              </div>
            </form>
          )}

          <details style={styles.historyBlock}>
            <summary style={styles.historyTitle}>History</summary>
            <ul style={styles.history}>
              {historyLines(selected, formatTime, isRevealed(selected)).map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </details>
        </section>
      </div>
    );

  */
  return (
    // the screen's one KitTheme now sits in FactsReview, around the page view as well
    // <KitTheme>
      <div style={styles.container}>
        {/* request 11-23: one table beside the page, nothing above it; the old column is kept */}
        {/*
        <p role="status" style={message === null ? styles.messageEmpty : message.isError ? styles.messageError : styles.message}>
          {message?.text ?? ''}
        </p>
        {!load.complete && <p style={styles.muted}>{`Showing the first ${facts.length} values, not all of them.`}</p>}
        {yearWait !== null && <p style={styles.muted}>{yearWait}</p>}
        */}
        {/* the header above says the counts once; each column only names its part
        {summary !== null && <h3 style={styles.groupTitle}>{toCheckWords(summary)}</h3>} */}
        {/*
        {cards.length > 0 && <h3 style={styles.groupTitle}>To check</h3>}
        {cards.length > 0 && (
          <div
            ref={cardsRef}
            tabIndex={0}
            role="group"
            aria-label="Answers to check"
            style={styles.cards}
            onFocus={() => {
              setRegion('cards');
              setCardsFocused(true);
            }}
            onBlur={() => setCardsFocused(false)}
            onKeyDown={(event) => onPaneKeyDown(event, 'DIV')}
          >
            {cardList.map((item) => (item.kind === 'card' ? renderCard(item.fact) : renderYesNoGroup(item.lines)))}
          </div>
        )}
        {cards.length > 0 && keysHintShown && <p style={styles.keysHint}>↑ ↓ move · A right · E or R fix</p>}

        {sureRows.length > 0 && <div style={styles.all} onFocus={() => setRegion('list')}>
        */}
          {/* <p style={styles.subline}>
            {counts.decided} of {counts.total} decided
            {!load.complete && ` · showing the first ${facts.length} values, not all of them`}
          </p> */}
          {/* counted by answers, as the header's "look right" and the save button are
          <h3 style={styles.groupTitle}>{sureRowsWords(sureRows.flatMap((row) => row.facts).length)}</h3> */}
        {/*
          <h3 style={styles.groupTitle}>Sure answers</h3>
          <div
            ref={listRef}
            role="grid"
            aria-label="Sure answers"
            aria-activedescendant={selectedSureRow === null ? undefined : `fact-${selectedSureRow}`}
            tabIndex={0}
            style={styles.list}
            data-answers-table
            onFocus={(event) => setListFocused(event.target === event.currentTarget)}
            onBlur={() => {
              setListFocused(false);
              stopFocusRetries();
            }}
            onKeyDown={(event) => onPaneKeyDown(event, 'DIV')}
          >
            <div role="row" data-answers-row data-answers-head style={styles.headRow}>
              <span role="columnheader" data-cell="line">Line</span>
              <span role="columnheader" data-cell="name">Name</span>
              <span role="columnheader" data-cell="amount" style={styles.headAmount}>Value</span>
        */}
              {/* <span role="columnheader" data-cell="status"><span style={styles.messageEmpty}>Status</span></span>
              <span role="columnheader" data-cell="edit"><span style={styles.messageEmpty}>Edit amount</span></span> */}
        {/*
            </div>
        */}
            {/* {grouped.order.map(renderRow)} */}
        {/*
            {sureRows.map(renderSureRow)}
          </div>
        */}
          {/* {keysHintShown && <p style={styles.keysHint}>↑ ↓ move · A approve · E edit · R reject</p>} */}
        {/*
          {keysHintShown && <p style={styles.keysHint}>↑ ↓ move</p>}
        </div>}

        <div style={styles.restBar} data-review-rest>
          <Button
            variant={restIsPrimary ? 'solid' : 'outline'} color={restIsPrimary ? 'accent' : 'neutral'}
            style={restIsPrimary ? undefined : styles.edge}
            disabled={counts.ready === 0 || sending}
            onFocus={stopFocusRetries}
            onClick={approveReady}
          >
        */}
            {/* {approveRestWords(counts.ready, cards.length)} */}
        {/*
            {saveSureWords(counts.ready, summary?.toCheck ?? 0)}
          </Button>
        </div>
        */}
        <div style={styles.all}>
          <div style={styles.tableBar} data-review-rest>
            <Button
              variant="solid"
              color="accent"
              disabled={bulk.length === 0 || sending || tooMany}
              aria-busy={sending}
              onFocus={stopFocusRetries}
              onClick={() => void approveAll()}
            >
              {approveAllFailed && !tooMany ? RETRY_APPROVE_ALL_WORDS : APPROVE_ALL_WORDS}
            </Button>
            {tooMany && bulk.length > 0 && <p style={styles.muted}>{APPROVE_ALL_TOO_MANY_WORDS}</p>}
            <p role="status" style={message === null ? styles.messageEmpty : message.isError ? styles.messageError : styles.message}>
              {message?.text ?? ''}
            </p>
          </div>
          <div
            ref={listRef}
            role="grid"
            aria-label="Answers"
            aria-activedescendant={selectedRow === null ? undefined : `fact-${selectedRow}`}
            tabIndex={0}
            style={styles.list}
            data-answers-table
            onFocus={(event) => {
              setRegion('list');
              setListFocused(event.target === event.currentTarget);
            }}
            onBlur={() => {
              setListFocused(false);
              stopFocusRetries();
            }}
            onKeyDown={(event) => onPaneKeyDown(event, 'DIV')}
          >
            <div role="row" data-answers-row data-answers-head style={styles.headRow}>
              <span role="columnheader" data-cell="line">Line</span>
              <span role="columnheader" data-cell="name">Name</span>
              <span role="columnheader" data-cell="amount" style={styles.headAmount}>Amount</span>
              <span role="columnheader" data-cell="actions"><span style={styles.messageEmpty}>Approve or fix</span></span>
            </div>
            {formName !== null && (
              <div role="row" data-answers-group style={styles.groupRow}>
                <span role="gridcell" aria-colspan={4}>{formName}</span>
              </div>
            )}
            {answerTable.map(renderTableRow)}
          </div>
          {!load.complete && <p style={styles.muted}>{`Showing the first ${facts.length} values, not all of them.`}</p>}
          {yearWait !== null && <p style={styles.muted}>{yearWait}</p>}
        </div>
      </div>
    // </KitTheme>
  );
};

// one status pill per row, drawn from the theme's pill slots so a palette swap reaches it
const pillStyle = (tone: PillTone): CSSProperties => ({ ...styles.pill, background: look.pill[tone].background, color: look.pill[tone].text });

const styles: Record<string, CSSProperties> = {
  container: {
    fontFamily: font.family,
    fontSize: font.size.md,
    color: color.text,
    background: color.background,
    display: 'flex',
    flexDirection: 'column',
    // height: '100%',
    // #1239: at least the box's height, and taller with its rows, so the box's end room comes after the last row
    minHeight: '100%',
    minWidth: 0,
    boxSizing: 'border-box',
    padding: spacing[4],
    gap: spacing[2],
  },
  header: {
    position: 'sticky',
    top: 0,
    zIndex: 200,
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing[3],
    paddingBottom: spacing[2],
    borderBottom: LINE,
    background: color.background,
  },
  headerText: { minWidth: 0 },
  title: { margin: 0, fontSize: font.size.lg, fontWeight: 600 },
  subline: { margin: 0, color: color.textSecondary, fontVariantNumeric: 'tabular-nums' },
  button: {
    // an inline size beats the stylesheet, so a phone raises it through this variable (check-answers.css)
    minHeight: 'var(--answers-control-min-height, 32px)',
    minWidth: 44,
    padding: `0 ${spacing[3]}`,
    borderRadius: radius.sm,
    border: `1px solid ${PANE_COLORS.controlEdge}`,
    background: color.background,
    color: color.text,
    font: 'inherit',
    cursor: 'pointer',
  },
  message: { margin: 0, minHeight: 18, color: color.textSecondary },
  messageEmpty: { position: 'absolute', width: 1, height: 1, margin: -1, padding: 0, overflow: 'hidden', clipPath: 'inset(50%)', whiteSpace: 'nowrap' },
  // the kit's outline edge is under 3:1 on a card; the pane's edge passes in both themes
  edge: { borderColor: PANE_COLORS.controlEdge },
  messageError: { margin: 0, minHeight: 18, color: PANE_COLORS.errorText },
  // the answers table (look.row): the grid's columns live in check-answers.css, measured on the answers column
  list: {
    ['--answers-row-hover' as string]: look.row.hover,
    borderRadius: radius.md,
    border: LINE,
  },
  headRow: {
    position: 'sticky',
    top: 0,
    zIndex: 1,
    minHeight: 32,
    padding: `0 ${spacing[2]}`,
    fontSize: font.size.sm,
    fontWeight: look.row.headerWeight,
    color: look.row.headerColor,
    // no fill (house table header); the rest colour only keeps rows from showing through while it sticks
    background: look.row.rest,
    borderRadius: `${radius.md} ${radius.md} 0 0`,
  },
  headAmount: { textAlign: 'right' },
  row: {
    minHeight: look.row.height,
    padding: `0 ${spacing[2]}`,
    borderTop: `1px solid ${look.row.divider}`,
    background: look.row.rest,
    cursor: 'pointer',
  },
  rowSelected: { background: look.row.selected },
  rowFocused: { outline: `2px solid ${color.accent}`, outlineOffset: -2 },
  rowCode: { color: color.textSecondary, fontVariantNumeric: 'tabular-nums' },
  rowName: { minWidth: 0, display: 'flex', flexDirection: 'column', padding: '6px 0', overflowWrap: 'anywhere' },
  rowLine: { color: color.textSecondary, fontWeight: 400, fontSize: font.size.sm },
  rowHold: { color: color.textSecondary, fontSize: font.size.sm },
  rowValue: { fontVariantNumeric: 'tabular-nums', fontWeight: 500, textAlign: 'right', overflowWrap: 'anywhere' },
  pill: {
    display: 'inline-flex',
    alignItems: 'center',
    height: look.pill.height,
    padding: `0 ${spacing[2]}`,
    borderRadius: look.pill.radius,
    fontSize: look.pill.fontSize,
    fontWeight: look.pill.fontWeight,
    whiteSpace: 'nowrap',
  },
  inlineForm: { display: 'flex', alignItems: 'center', gap: spacing[1], minWidth: 0, padding: '4px 0' },
  inlineInput: { flex: '1 1 auto', minWidth: 0, minHeight: 32, borderColor: look.row.editEdge, textAlign: 'right', fontVariantNumeric: 'tabular-nums' },
  keysHint: { margin: 0, fontSize: font.size.sm, color: color.textSecondary },
  detail: {
    display: 'flex',
    flexDirection: 'column',
    gap: spacing[2],
    padding: `${spacing[2]} ${spacing[2]} ${spacing[3]}`,
    background: look.row.selected,
  },
  historyBlock: { color: color.textSecondary },
  detailMeta: {
    margin: 0,
    display: 'flex',
    flexWrap: 'wrap',
    gap: spacing[3],
    color: color.textSecondary,
  },
  detailValue: { color: color.text, fontVariantNumeric: 'tabular-nums', fontWeight: 500 },
  holdNote: { margin: 0, color: color.textSecondary },
  actions: { display: 'flex', flexWrap: 'wrap', gap: spacing[2] },
  form: { display: 'flex', flexDirection: 'column', gap: spacing[2] },
  fieldset: { border: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: spacing[1] },
  label: { fontWeight: 500, padding: 0 },
  radioRow: { display: 'flex', alignItems: 'center', gap: spacing[2], minHeight: 32, cursor: 'pointer' },
  radio: { width: 16, height: 16, margin: 0 },
  input: {
    minHeight: 36,
    padding: `0 ${spacing[2]}`,
    borderRadius: radius.sm,
    border: `1px solid ${PANE_COLORS.controlEdge}`,
    background: color.background,
    color: color.text,
    fontSize: 16,
    fontFamily: 'inherit',
  },
  muted: { margin: 0, color: color.textSecondary },
  // a toggle is a target: 24px at least, 44px on a phone (check-answers.css)
  historyTitle: { margin: 0, minHeight: 24, boxSizing: 'border-box', paddingBlock: 'var(--answers-toggle-padding, 4px)', fontSize: font.size.sm, fontWeight: 500, color: color.textSecondary, cursor: 'pointer' },
  history: { margin: 0, paddingLeft: spacing[4], color: color.textSecondary },
  skeletonList: { display: 'flex', flexDirection: 'column', gap: spacing[2] },
  skeletonRow: { height: 44, borderRadius: radius.sm, background: color.backgroundTertiary },
  errorBox: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: spacing[2] },
  errorText: { margin: 0, color: PANE_COLORS.errorText },
  cards: { display: 'flex', flexDirection: 'column', gap: spacing[3], outlineOffset: 2 },
  card: { boxSizing: 'border-box' },
  cardSelected: { outline: `2px solid ${color.accent}`, outlineOffset: -1 },
  cardBody: { color: color.text, display: 'flex', flexDirection: 'column', gap: card.gap, padding: card.padding },
  cardHead: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: spacing[3] },
  cardName: { fontWeight: 600 },
  cardCode: { color: color.textSecondary, fontVariantNumeric: 'tabular-nums', flex: '0 0 3.5rem' },
  groupTitle: { margin: 0, fontSize: font.size.md, fontWeight: 600, fontVariantNumeric: 'tabular-nums' },
  // the name gives way first, so an amount never breaks across lines on a phone
  cardValue: { fontVariantNumeric: 'tabular-nums', fontWeight: 600, fontSize: font.size.lg, textAlign: 'right', overflowWrap: 'anywhere', flexShrink: 0, maxWidth: '60%' },
  crop: {
    position: 'relative',
    height: 56,
    overflow: 'hidden',
    borderRadius: radius.sm,
    border: LINE,
    background: color.backgroundSecondary,
  },
  cropImage: { position: 'absolute', top: '50%', maxWidth: 'none', display: 'block' },
  decided: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: spacing[2] },
  decidedWords: { display: 'inline-flex', alignItems: 'center', gap: spacing[1], color: color.textSecondary },
  all: { display: 'flex', flexDirection: 'column', gap: spacing[2] },
  // pinned to the top of the table, so the one Approve all never scrolls out of reach
  tableBar: {
    position: 'sticky',
    top: 0,
    zIndex: 200,
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing[3],
    paddingBottom: spacing[2],
    background: color.background,
  },
  rowNameLine: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: spacing[2] },
  rowActions: { display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center', gap: spacing[1], padding: '4px 0' },
  // the whole row's width under the field, so each label shows in full and the buttons wrap instead (check-answers.css)
  rowResolve: { display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center', gap: spacing[1], padding: '0 0 6px' },
  rowRefusal: { color: PANE_COLORS.errorText, fontSize: font.size.sm },
  // twenty-ui's small Button: its word at md size, medium weight, spacing-2 padding inside a 1px edge
  // approveSpacer: { visibility: 'hidden', flexShrink: 0, whiteSpace: 'nowrap', fontSize: font.size.md, fontWeight: 500, paddingInline: `calc(${spacing[2]} + 1px)` },
  approveSpacer: { visibility: 'hidden', flexShrink: 0, whiteSpace: 'nowrap', fontSize: font.size.md, fontWeight: look.row.headerWeight, paddingInline: `calc(${spacing[2]} + 1px)` },
  // the form's cells sit in the row's own grid
  rowForm: { display: 'contents' },
  // an amount fits; the browser's default field width would squeeze the name column
  rowFixInput: { width: '8.5rem', flex: '0 1 auto' },
  rowFixFields: { display: 'flex', flexDirection: 'column', gap: spacing[1], padding: '4px 0', minWidth: 0 },
  rowFixField: { display: 'flex', alignItems: 'center', gap: spacing[1], minWidth: 0 },
  rowFixYear: { color: color.textSecondary, fontSize: font.size.sm, fontVariantNumeric: 'tabular-nums' },
  // its own line under the Fix buttons, quiet like the row's hold words
  resolveHint: { flexBasis: '100%', textAlign: 'right', color: color.textSecondary, fontSize: font.size.sm },
  groupRow: { padding: `6px ${spacing[2]}`, borderTop: `1px solid ${look.row.divider}`, color: color.textSecondary, fontSize: font.size.sm, fontWeight: 500 },
  // pinned to the bottom of the answers column, so the one filled button never scrolls out of reach
  restBar: {
    position: 'sticky',
    bottom: 0,
    zIndex: 200,
    display: 'flex',
    flexWrap: 'wrap',
    gap: spacing[2],
    padding: `${spacing[3]} 0`,
    borderTop: LINE,
    background: color.background,
  },
};

const FactsReview = () => {
  const [page, setPage] = useState(1);
  const [selection, setSelection] = useState<PaneFact | null>(null);
  const [readingStatus, setReadingStatus] = useState<string | null>(null);
  const [summary, setSummary] = useState<ReviewSummary | null>(null);
  // the page view draws inside KitTheme too, so a token set on the theme reaches the page and the table alike
  // return <DocumentReview selection={selection} page={page} onPageChange={setPage} onReadingStatus={setReadingStatus} summary={summary}>
  return <KitTheme><DocumentReview selection={selection} page={page} onPageChange={setPage} onReadingStatus={setReadingStatus} summary={summary}>
    <FactsReviewPane onSelectFact={setSelection} onSelectPage={setPage} readingStatus={readingStatus} onSummary={setSummary} />
  </DocumentReview></KitTheme>;
};

export default defineFrontComponent({
  universalIdentifier: FACTS_REVIEW_FRONT_COMPONENT_UNIVERSAL_IDENTIFIER,
  name: 'review-values',
  description: 'Approve, edit or reject the values read from a document.',
  component: FactsReview,
  widgetAvailability: {
    pageLayoutType: PageLayoutType.RECORD_PAGE,
    objectUniversalIdentifiers: [EXTRACTED_DOCUMENT_UNIVERSAL_IDENTIFIER],
  },
});
