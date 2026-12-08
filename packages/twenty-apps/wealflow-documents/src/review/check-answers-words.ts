import FIGURE_SETTINGS from '../figures/figure-settings.json' with { type: 'json' };
import { factTitle, isConfirmed, isSinFact, shownValue, viewerBox, YEAR_BEFORE_WORDS, type PaneFact, type ViewerBox } from './facts-pane-model.ts';
import { isHeld } from './held-facts.ts';
import { BLANK_ON_PAGE_REASON, LINE_REFERENCE_REASON, NOT_ON_PAGE_REASON } from './review-calls.ts';
// import { MAX_FACTS_PER_REQUEST } from './review-limits.ts';
import { MAX_SHOWN_IDS } from './review-limits.ts';

// The Check answers screen's words and rules. No server imports: the screen bundles this file.

// The answers the reader wasn't sure of. A decision never clears a hold, so a card stays after it.
export const checkCards = <TFact extends Pick<PaneFact, 'holdReason'>>(listed: readonly TFact[]): TFact[] => listed.filter(isHeld);

// A notice reads some amounts twice: the named answer the client's page shows, and the printed row
// it was read from. Both stay rows to decide; when their names match, this tag tells them apart.
export const CLIENT_PAGE_WORDS = 'Goes on the client’s page';

// The named answers a client's page shows: the figures set by an exact field. The figures engine
// itself can't be bundled here (it reads seals with node:crypto); a T1 line is set by where its
// name starts, and is a printed row itself.
const CLIENT_FIGURE_FIELDS: ReadonlySet<string> = new Set(
  FIGURE_SETTINGS.families.flatMap((family) => family.figures.flatMap((figure) => ('field' in figure && typeof figure.field === 'string' ? [figure.field] : []))),
);
const isClientFigure = (fieldName: string): boolean => CLIENT_FIGURE_FIELDS.has(fieldName);

const shownName = (fact: Pick<PaneFact, 'fieldName' | 'fieldLabel'>): string =>
  (fact.fieldLabel || factTitle(fact.fieldName).name).trim().toLowerCase();

// The figures another listed value, not a figure itself, shares a name with. A figure's own row in
// another year has the same field, so it never counts.
export const clientPageTwins = (listed: readonly Pick<PaneFact, 'id' | 'fieldName' | 'fieldLabel'>[]): Set<string> => {
  const otherNames = new Set(listed.filter((fact) => !isClientFigure(fact.fieldName)).map(shownName));
  return new Set(listed.filter((fact) => isClientFigure(fact.fieldName) && otherNames.has(shownName(fact))).map((fact) => fact.id));
};

// The grey words beside a value's name, joined: "Line 48400 · 2024".
export const tagWords = (parts: readonly (string | null)[]): string | null => {
  const shown = parts.filter((part): part is string => part !== null && part !== '');
  return shown.length === 0 ? null : shown.join(' · ');
};

export type ReviewSummary = { toCheck: number; cards: number; lookRight: number; ready: number; year: number | null };

export const reviewSummary = (listed: readonly PaneFact[], year: number | null, ready: number): ReviewSummary => {
  const cards = checkCards(listed);
  return { toCheck: cards.filter((fact) => !isConfirmed(fact)).length, cards: cards.length, lookRight: listed.length - cards.length, ready, year };
};

// Every card decided and nothing left to approve: the next step is the next document.
export const isReviewFinished = (summary: ReviewSummary | null): boolean =>
  summary !== null && summary.toCheck === 0 && summary.ready === 0;

// A key on a card's own buttons acts on that card, whatever is selected; elsewhere on the
// selected card. Null means the selection isn't a card, so the key only moves to the first one.
export const cardKeyTarget = (keyCardId: string | null, selectedId: string | null, cardIds: readonly string[]): string | null => {
  const target = keyCardId ?? selectedId;
  return target !== null && cardIds.includes(target) ? target : null;
};

export const summaryWords = ({ toCheck, cards, lookRight }: ReviewSummary): string => {
  const right = `${lookRight} ${lookRight === 1 ? 'looks' : 'look'} right`;
  if (cards === 0) return `Nothing to check · ${right}`;
  return toCheck === 0 ? `All checked · ${right}` : `${toCheck} to check · ${right}`;
};

export const WHOSE_FIRST_WORDS = 'First, whose is it?';

const TITLE_WORDS: Readonly<Record<string, string>> = {
  T1: 'T1',
  T2: 'T2',
  NOA: 'Notice of assessment',
  TAX_FORM: 'Tax slip',
  CRA_ACCOUNT_STATEMENT: 'CRA account statement',
  CORPORATE_FINANCIALS: 'Financial statements',
};

// "T1 2024", "Notice of assessment 2023"; a family with no year shows its words only.
export const documentTitle = (family: string | null | undefined, year: number | null): string =>
  [TITLE_WORDS[family ?? ''] ?? 'Document', ...(year === null ? [] : [String(year)])].join(' ');

export const headerTitle = (title: string, clientName: string | null): string =>
  clientName === null || clientName.trim() === '' ? title : `${title} · ${clientName.trim()}`;

// "Is this Maya Lindqvist’s T1?", "… notice of assessment?"
export const questionKind = (family: string | null | undefined): string => {
  const words = TITLE_WORDS[family ?? ''] ?? 'document';
  return /^T\d$/.test(words) ? words : words.toLowerCase();
};

// The one client to ask about: a single match, and no one hinted by last name only.
export const onlyCandidate = <TMatch>(matches: readonly TMatch[], hints: readonly unknown[]): TMatch | null =>
  matches.length === 1 && hints.length === 0 ? matches[0] : null;

// Whose is it comes first and alone, but never while the answer needs the values below
// (a company that can be made only once its name is approved, or values that disagree).
export const clientQuestionOpen = ({ state, linked, needsAnswers }: { state: 'loading' | 'ready' | 'refused' | 'failed'; linked: boolean; needsAnswers: boolean }): boolean =>
  !linked && (state === 'loading' || (state === 'ready' && !needsAnswers));

// The strip of the page a card shows: the line from the page's left edge, where its label starts,
// to just past the amount, centred on it. A SIN's line is never cropped.
const CROP_WIDTH = 0.6;
const CROP_MARGIN = 0.02;
export type LineCrop = { left: number; span: number; centre: number; box: ViewerBox };

export const lineCrop = (fact: Pick<PaneFact, 'fieldName' | 'boxX' | 'boxY' | 'boxWidth' | 'boxHeight'>): LineCrop | null => {
  if (isSinFact(fact.fieldName)) return null;
  const box = viewerBox(fact);
  if (box === null) return null;
  // an amount near the left still gets a strip at least CROP_WIDTH wide, so it is never blown up
  const end = Math.min(1, Math.max(CROP_WIDTH, box.x + box.width + CROP_MARGIN));
  return { left: 0, span: end, centre: box.y + box.height / 2, box };
};

type CardFact = Pick<PaneFact, 'holdReason' | 'pageNumber' | 'fieldName' | 'boxX' | 'boxY' | 'boxWidth' | 'boxHeight'>;

// A card offers Show page only beside its strip of the page.
export const cardShowsPage = (fact: CardFact): boolean => fact.pageNumber !== null && lineCrop(fact) !== null;

// #1108: every action once per answer. A card's value is decided on its card (Right, Fix), so the
// full list adds no Approve, Edit or Reject for it, and Show page only when the card has none.
export const listActions = (fact: CardFact): { decide: boolean; showPage: boolean } => {
  const onCard = checkCards([fact]).length === 1;
  return { decide: !onCard, showPage: fact.pageNumber !== null && !(onCard && cardShowsPage(fact)) };
};

// The full list's next step for an answer with a card, beside "Go to its card".
export const ON_CARD_WORDS = 'Decide it on its card above.';

const AMOUNT = /^[-−(]?\$?\s?[0-9][0-9,.\s]*\)?$/;

export const fixLabel = (fact: Pick<PaneFact, 'fieldName' | 'status' | 'editedValue' | 'extractedValue'>): string =>
  !isSinFact(fact.fieldName) && AMOUNT.test(shownValue(fact).trim()) ? 'Right amount' : 'Right value';

// What a decided card says in place of its buttons; the card's name and amount sit above it.
// The fixed reasons a reject can carry, said in the row's own words; any other reason is the advisor's.
// One line under Fix, so "isn't on the page" and "blank on the page" are never taken for each other.
export const RESOLVE_HINT_WORDS = 'Not on the page: the line isn’t printed. Blank on the page: it’s printed with no amount.';
export const resolveHintWords = (mixed: boolean): string =>
  mixed ? `${RESOLVE_HINT_WORDS} A line reference or blank is saved only for the year with no amount.` : RESOLVE_HINT_WORDS;
export const LINE_REFERENCE_ROW_WORDS = 'Line reference';
export const BLANK_ON_PAGE_ROW_WORDS = 'Blank on the page';
const RESOLVED_WORDS: Readonly<Record<string, string>> = {
  [NOT_ON_PAGE_REASON]: 'Not on the page',
  [LINE_REFERENCE_REASON]: LINE_REFERENCE_ROW_WORDS,
  [BLANK_ON_PAGE_REASON]: BLANK_ON_PAGE_ROW_WORDS,
};
const resolvedWords = (reason: string | null | undefined): string | null => (reason == null ? null : (RESOLVED_WORDS[reason] ?? null));

export const decidedWords = (fact: Pick<PaneFact, 'status' | 'reviewedAt' | 'rejectReason'>): string | null => {
  if (!isConfirmed(fact)) return null;
  if (fact.status === 'APPROVED') return 'Marked right';
  if (fact.status === 'EDITED') return 'Fixed';
  // if (fact.status === 'REJECTED') return fact.rejectReason === NOT_ON_PAGE_REASON ? 'Not on the page' : `Rejected: ${fact.rejectReason ?? 'no reason given'}`;
  if (fact.status === 'REJECTED') return resolvedWords(fact.rejectReason) ?? `Rejected: ${fact.rejectReason ?? 'no reason given'}`;
  return null;
};

export const approveRestWords = (ready: number, cards: number): string =>
  ready === 0 ? 'Nothing left to approve' : cards === 0 ? `Approve all ${ready}` : `Approve the other ${ready}`;

// the request 11-22: one row per line, the code, the name and the value. A line read for more than
// one year is one row, each value named by its year; a line with a year missing or repeated stays
// a row per value, so two values are never shown under one label.
export type AnswerRow<TFact> = { id: string; facts: TFact[] };

export const answerRows = <TFact extends Pick<PaneFact, 'id' | 'fieldName'>>(facts: readonly TFact[], yearOf: (fact: TFact) => string | null): AnswerRow<TFact>[] => {
  const byLine = new Map<string, TFact[]>();
  for (const fact of facts) byLine.set(fact.fieldName, [...(byLine.get(fact.fieldName) ?? []), fact]);
  const joins = (members: readonly TFact[]) => {
    const years = members.map(yearOf);
    return members.length > 1 && years.every((year) => year !== null) && new Set(years).size === members.length;
  };
  const rows: AnswerRow<TFact>[] = [];
  for (const fact of facts) {
    const members = byLine.get(fact.fieldName) ?? [fact];
    if (!joins(members)) rows.push({ id: fact.id, facts: [fact] });
    else if (members[0].id === fact.id) {
      const inYearOrder = [...members].sort((left, right) => (yearOf(left) ?? '').localeCompare(yearOf(right) ?? '', undefined, { numeric: true }));
      rows.push({ id: inYearOrder[0].id, facts: inYearOrder });
    }
  }
  return rows;
};

// "2024: 1,000 · 2025: 2,000". One value is named by its year only when its line has another year.
export const yearValueWords = <TFact>(facts: readonly TFact[], yearOf: (fact: TFact) => string | null, valueOf: (fact: TFact) => string, named = facts.length > 1): string =>
  facts
    .map((fact) => {
      const year = named ? yearOf(fact) : null;
      return year === null ? valueOf(fact) : `${year}: ${valueOf(fact)}`;
    })
    .join(' · ');

// The lines read more than once. Each of their values is named by its year, on a card or a sure
// row, so a sure value beside its other year's card, or a repeated year, never loses its year.
export const linesReadTwice = (facts: readonly Pick<PaneFact, 'fieldName'>[]): Set<string> => {
  const seen = new Set<string>();
  const twice = new Set<string>();
  for (const fact of facts) (seen.has(fact.fieldName) ? twice : seen).add(fact.fieldName);
  return twice;
};

// Floor motion rule: the page box jumps to the line, with no glide, when the reader asks for less motion.
export const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';
export const pageBoxScrollBehavior = (matchMedia: ((query: string) => { matches: boolean }) | undefined): 'auto' | 'smooth' =>
  typeof matchMedia === 'function' && matchMedia(REDUCED_MOTION_QUERY).matches ? 'auto' : 'smooth';

// The progress line: only the answers the reader wasn't sure of are counted.
export const toCheckWords = ({ toCheck, cards }: Pick<ReviewSummary, 'toCheck' | 'cards'>): string =>
  cards === 0 ? 'Nothing to check' : toCheck === 0 ? 'All checked' : `${toCheck} to check`;

export const sureRowsWords = (rows: number): string => `${rows} sure ${rows === 1 ? 'answer' : 'answers'}`;

// The one sealed save for the sure answers (Approve ready, worded for the owner). It works at any
// time, as Approve ready always did; "Done" once nothing is left to check.
export const saveSureWords = (ready: number, toCheck: number): string =>
  ready === 0 ? 'Nothing left to save' : `${toCheck === 0 ? 'Done: save' : 'Save'} the ${ready} sure ${ready === 1 ? 'answer' : 'answers'} to the client`;

// The page box's scroll that centres the marked line in it, never above the top of the page.
export const pageBoxScrollTop = (scrollTop: number, box: { top: number }, mark: { top: number; height: number }, viewHeight: number): number =>
  Math.max(0, scrollTop + (mark.top - box.top) - (viewHeight - mark.height) / 2);

// Owner 11-23: one table. The answers to check come first, then the rest, each part in the
// pane's order. A decision never clears a hold, so a row never jumps when it is decided.
export const tableRows = <TFact extends Pick<PaneFact, 'id' | 'fieldName' | 'holdReason'>>(listed: readonly TFact[], yearOf: (fact: TFact) => string | null): AnswerRow<TFact>[] => [
  ...answerRows(listed.filter(isHeld), yearOf),
  ...answerRows(listed.filter((fact) => !isHeld(fact)), yearOf),
];

export const undecidedFacts = <TFact extends Pick<PaneFact, 'status' | 'reviewedAt'>>(row: AnswerRow<TFact>): TFact[] => row.facts.filter((fact) => !isConfirmed(fact));

// walkthrough 11-25: a decided row has Change, which opens it again for Fix and Approve. Its decided
// years count as open until a new decision lands; the new one goes through the same request as a first.
export const CHANGE_WORDS = 'Change';
export const openFacts = <TFact extends Pick<PaneFact, 'id' | 'status' | 'reviewedAt'>>(row: AnswerRow<TFact>, reopened: ReadonlySet<string>): TFact[] =>
  row.facts.filter((fact) => !isConfirmed(fact) || reopened.has(fact.id));
export const reopenRow = (reopened: ReadonlySet<string>, row: AnswerRow<Pick<PaneFact, 'id'>>): ReadonlySet<string> =>
  new Set([...reopened, ...row.facts.map((fact) => fact.id)]);
// once a decision on the row lands, the whole row closes again, its years left as read too
export const settleRow = (reopened: ReadonlySet<string>, row: AnswerRow<Pick<PaneFact, 'id'>>): ReadonlySet<string> =>
  row.facts.some((fact) => reopened.has(fact.id)) ? new Set([...reopened].filter((id) => !row.facts.some((fact) => fact.id === id))) : reopened;
// Approve on an opened row sends only the years not approved already; an approved year stays as it is
// export const yearsToApprove = <TFact extends Pick<PaneFact, 'status' | 'reviewedAt'>>(open: readonly TFact[]): TFact[] =>
//   open.filter((fact) => !(isConfirmed(fact) && fact.status === 'APPROVED'));
// CR-2 P1 on PR 1262: a Fixed year is approved already, with the advisor's value. A plain approve would
// store APPROVED and every reader would show the value read again, so it is never sent for one. To
// go back to the read value, Fix with it: the server stores an edit equal to the read value as APPROVED.
export const yearsToApprove = <TFact extends Pick<PaneFact, 'status' | 'reviewedAt'>>(open: readonly TFact[]): TFact[] =>
  open.filter((fact) => !isConfirmed(fact) || fact.status === 'REJECTED');
// CR-2 P2 on PR 1262: a first Approve also approved the row's same-amount copies on other pages, and a
// new decision is sent for the row only, so a copy would keep the old one. Until the copies are decided
// again with the row, a row with a decided copy has no Change (a known limit for the demo).
export const canChange = <TFact extends Pick<PaneFact, 'status' | 'reviewedAt'>>(
  row: AnswerRow<Pick<PaneFact, 'id'>>,
  foldedUnder: ReadonlyMap<string, readonly { fact: TFact }[]>,
): boolean => !row.facts.some((fact) => (foldedUnder.get(fact.id) ?? []).some((copy) => isConfirmed(copy.fact)));

// One small pill, only on an answer to check that is still undecided.
export const CHECK_PILL_WORDS = 'Check';
export const rowNeedsCheck = (row: AnswerRow<Pick<PaneFact, 'holdReason' | 'status' | 'reviewedAt'>>): boolean =>
  row.facts.some((fact) => isHeld(fact) && !isConfirmed(fact));

const DECIDED_ROW_WORDS: Readonly<Record<string, string>> = { APPROVED: 'Approved', EDITED: 'Fixed', REJECTED: 'Rejected' };
// What a decided row shows in place of its buttons; a line's two years say each only when they differ.
// export const rowDecidedWords = (facts: readonly Pick<PaneFact, 'status'>[]): string =>
//   [...new Set(facts.map((fact) => DECIDED_ROW_WORDS[fact.status] ?? 'Decided'))].join(' · ');
export const NOT_ON_PAGE_ROW_WORDS = 'Not on the page';
// export const rowDecidedWords = (facts: readonly Pick<PaneFact, 'status' | 'rejectReason'>[]): string =>
//   [...new Set(facts.map((fact) => (fact.status === 'REJECTED' && fact.rejectReason === NOT_ON_PAGE_REASON ? NOT_ON_PAGE_ROW_WORDS : (DECIDED_ROW_WORDS[fact.status] ?? 'Decided'))))].join(' · ');
// #1220: a row settled as a line reference or as blank on the page says so, like "Not on the page".
export const rowDecidedWords = (facts: readonly Pick<PaneFact, 'status' | 'rejectReason'>[]): string =>
  [...new Set(facts.map((fact) => (fact.status === 'REJECTED' ? resolvedWords(fact.rejectReason) : null) ?? DECIDED_ROW_WORDS[fact.status] ?? 'Decided'))].join(' · ');

// A form name every row repeats in brackets, "(RRSP deduction limit statement)", is said once as
// the table's group heading. Null unless every name (two or more) ends with the same one.
const BRACKETED_END = /\s*\(([^()]+)\)\s*$/;
export const sharedFormName = (names: readonly string[]): string | null => {
  const ends = names.map((name) => BRACKETED_END.exec(name)?.[1] ?? null);
  return names.length > 1 && ends[0] !== null && ends.every((end) => end === ends[0]) ? ends[0] : null;
};
export const withoutFormName = (name: string, formName: string | null): string =>
  formName === null ? name : name.replace(BRACKETED_END, '');

export const APPROVE_ALL_WORDS = 'Approve all';
export const RETRY_APPROVE_ALL_WORDS = 'Retry';
// After Approve all: what was approved, and what still waits on its own row (a SIN, or a value
// with two owners).
// export const approveAllDoneWords = (approved: number, left: number): string =>
//   `Approved ${approved}.${left === 0 ? '' : ` ${left} still ${left === 1 ? 'needs its' : 'need their'} own Approve.`}`;
// #1220: and the rows skipped because nothing was read for them, to settle one by one.
const skippedWords = (skipped: number): string =>
  skipped === 0 ? '' : ` Skipped ${skipped} with no amount; ${skipped === 1 ? 'check it on its own' : 'check them one by one'}.`;
export const approveAllDoneWords = (approved: number, left: number, skipped = 0): string =>
  `Approved ${approved}.${skippedWords(skipped)}${left === 0 ? '' : ` ${left} still ${left === 1 ? 'needs its' : 'need their'} own Approve.`}`;

// A row names a printed year only. "Not tied to a year" and the like stay off the table.
// "Year before" stays too (#642): with no tax year read, it is all that tells a line's two values apart.
const FOUR_DIGIT_YEAR = /^[0-9]{4}$/;
// export const tableYear = (tag: string | null): string | null => (tag !== null && FOUR_DIGIT_YEAR.test(tag) ? tag : null);
export const tableYear = (tag: string | null): string | null => (tag !== null && (FOUR_DIGIT_YEAR.test(tag) || tag === YEAR_BEFORE_WORDS) ? tag : null);

// The route refuses more than its cap in one request, and a cut-short list outright. Pressing again
// would only be refused again, so the screen says so plainly instead of offering Retry.
export const APPROVE_ALL_TOO_MANY_WORDS = 'Too many to approve at once — approve some rows first.';
// export const approveAllTooMany = (count: number, complete: boolean): boolean => !complete || count > MAX_FACTS_PER_REQUEST;
// Over the per-request cap the screen sends parts, so only a cut-short list (or more ids than one request may list) is held.
export const approveAllTooMany = (count: number, complete: boolean): boolean => !complete || count > MAX_SHOWN_IDS;
