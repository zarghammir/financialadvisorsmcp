import type { CSSProperties } from 'react';

import { isValueYear, isYearlessField, TAX_YEAR_FIELDS, VALUE_YEAR_BASES, yearWords } from '../fact-year/value-year.ts';
import { t1OfficialName } from '../extract/t1-line-book.ts';
import { approvesNothing, isHeld } from './held-facts.ts';
import { paneRows, readyOnLines } from './line-rows.ts';

export type PaneFact = {
  id: string;
  fieldName: string;
  fieldLabel?: string | null;
  extractionState?: string | null;
  extractedValue: string | null;
  editedValue: string | null;
  status: string;
  holdReason: string | null;
  reviewRound: number | null;
  pageNumber: number | null;
  boxX: number | null;
  boxY: number | null;
  boxWidth: number | null;
  boxHeight: number | null;
  rejectReason: string | null;
  reviewedAt: string | null;
  reviewerName: string | null;
  readAt: string | null;
  // Empty means no year (#620).
  valueYear?: number | null;
  // How the year was worked out (#642). Only PRIOR_YEAR changes what the pane shows.
  valueYearBasis?: string | null;
};

// The props agreed with L5 for <DocumentViewer key={documentId} fileUrl page onPageChange box boxLabel />.
export type ViewerBox = { x: number; y: number; width: number; height: number };

export const REJECT_REASONS = ['Wrong value', 'Not on this document', 'Not this client’s'] as const;

const sentenceCase = (words: string): string =>
  words === '' ? '' : words.charAt(0).toUpperCase() + words.slice(1);

// Only the SIN is hidden in WealFlow: masked until Show, and never in the edit field.
const SIN_FIELD_NAME = /(?:^|[._\s])sin(?:$|[._\s])|social[_\s]?insurance/i;

export const isSinFact = (fieldName: string): boolean => SIN_FIELD_NAME.test(fieldName);

// #1026: a notice row whose label isn't the book's, named by its page and line (check-facts'
// UNKNOWN_LABEL_ROW). The same name on two documents is two unrelated rows: never one value.
export const isUnknownLabelRow = (fieldName: string): boolean => /^[a-z0-9_]+\.row_unknown_label_/.test(fieldName);

export const maskSin = (value: string): string => {
  const digits = value.replace(/\D/g, '');
  return `••• ••• ${digits.length >= 3 ? digits.slice(-3) : '•••'}`;
};

// Every value the pane shows goes through here, so a SIN is never in clear unless Show was pressed.
// #841: a notice's kind is shown by its full name; the stored value stays the reader's word
const NOTICE_KINDS: ReadonlyMap<string, string> = new Map([
  ['assessment', 'Notice of assessment (NOA)'],
  ['reassessment', 'Notice of reassessment (NOA)'],
]);

export const displayValue = (value: string | null, fieldName: string, revealed: boolean): string => {
  const text = value ?? '';
  if (fieldName === 'noa.kind') return NOTICE_KINDS.get(text) ?? text;
  return text !== '' && isSinFact(fieldName) && !revealed ? maskSin(text) : text;
};

// t1.line_15000_total_income → { name: 'Total income', line: '15000' }
// #818: a T1 value another page prints beside the line's answer ends with that page's form
const SUPPORTING = /^t1\..*\.on_([a-z0-9_]+)$/;
const FORM_WORDS: Readonly<Record<string, string>> = { worksheet: 'a worksheet', summary: 'a summary', other_page: 'another page' };
export const supportingForm = (fieldName: string): string | null => {
  const found = SUPPORTING.exec(fieldName);
  if (found === null) return null;
  return FORM_WORDS[found[1]] ?? found[1].toUpperCase().replace(/_/g, '-');
};

export const factTitle = (fieldName: string): { name: string; line: string | null } => {
  if (isSinFact(fieldName)) return { name: 'SIN', line: null };
  const on = supportingForm(fieldName);
  if (on !== null) {
    const answer = factTitle(fieldName.slice(0, fieldName.lastIndexOf('.on_')));
    return { ...answer, name: `${answer.name} (on ${on})` };
  }
  const dotted = fieldName.includes('.') ? fieldName.slice(fieldName.indexOf('.') + 1) : fieldName;
  // A NOA row with no line code is stored as noa.row_<label>; the row_ is not part of its name.
  const bare = fieldName.toLowerCase().startsWith('noa.') ? dotted.replace(/^row_/i, '') : dotted;
  const lineMatch = /(?:^|[_\s.])line[_\s]?([0-9]{3,5})(?=$|[_\s.])/i.exec(bare);
  const rest = (lineMatch ? bare.replace(lineMatch[0], ' ') : bare)
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_.\s]+/g, ' ')
    .trim()
    .toLowerCase();
  // #818: a T1 line is named by the CRA's line book from its code, never by the name it was stored under
  const official = lineMatch !== null && fieldName.startsWith('t1.') ? t1OfficialName(lineMatch[1]) : undefined;
  return {
    name: official ?? (sentenceCase(rest) || (lineMatch ? `Line ${lineMatch[1]}` : fieldName)),
    line: lineMatch?.[1] ?? null,
  };
};

// The grey second line under a value's name. None when the name already is the line.
export const lineTag = (fieldName: string): string | null => {
  const { name, line } = factTitle(fieldName);
  return line !== null && !name.startsWith('Line ') ? `Line ${line}` : null;
};

// #892: the tax year read for the document, approved or not, for the pane's
// words only. Storage still files a year only once it is approved. Two that disagree are none.
export const readTaxYear = (facts: readonly Pick<PaneFact, 'fieldName' | 'status' | 'editedValue' | 'extractedValue'>[]): number | null => {
  const years = new Set(
    facts
      .filter((fact) => TAX_YEAR_FIELDS.includes(fact.fieldName) && fact.status !== 'REJECTED')
      .map((fact) => shownValue(fact).trim())
      .filter((text) => /^[0-9]{4}$/.test(text))
      .map(Number)
      .filter(isValueYear),
  );
  return years.size === 1 ? [...years][0] : null;
};

// With no tax year row at all there is nothing to check, so the pane must not say to check it.
export const hasTaxYearRow = (facts: readonly Pick<PaneFact, 'fieldName'>[]): boolean =>
  facts.some((fact) => TAX_YEAR_FIELDS.includes(fact.fieldName));

export const TO_CONFIRM_WORDS = 'to confirm';
export const CHECK_TAX_YEAR_WORDS = 'Check the tax year first';
export const NO_TAX_YEAR_READ_WORDS = 'No tax year was read';

type YearFact = Pick<PaneFact, 'fieldName' | 'valueYear' | 'valueYearBasis'>;

// const followsTaxYear = (fact: YearFact): boolean => TAX_YEAR_FIELDS.some((field) => fact.fieldName.startsWith(`${field.split('.')[0]}.`));
// #1228: a name, a birth date or the tax year itself is never filed under the return's year
const followsTaxYear = (fact: YearFact): boolean =>
  !isYearlessField(fact.fieldName) && TAX_YEAR_FIELDS.some((field) => fact.fieldName.startsWith(`${field.split('.')[0]}.`));

const BASIS_OFFSETS: ReadonlyMap<string, number> = new Map([
  [VALUE_YEAR_BASES.DOCUMENT, 0],
  [VALUE_YEAR_BASES.NEXT_YEAR, 1],
  [VALUE_YEAR_BASES.PRIOR_YEAR, -1],
]);

// The year a value with none stored will take once the read tax year is approved; null when it
// follows no tax year, or none was read.
const yearToConfirm = (fact: YearFact, readYear: number | null): number | null => {
  const offset = BASIS_OFFSETS.get(fact.valueYearBasis ?? '');
  const year = offset === undefined || readYear === null || !followsTaxYear(fact) ? null : readYear + offset;
  return isValueYear(year) ? year : null;
};

// The year a row is told apart by: the stored one, else the one still to confirm.
// const shownYear = (fact: YearFact, readYear: number | null): number | null =>
//   isValueYear(fact.valueYear) ? fact.valueYear : yearToConfirm(fact, readYear);
// #1228: a year stored on one before the fix is not shown
const shownYear = (fact: YearFact, readYear: number | null): number | null =>
  isYearlessField(fact.fieldName) ? null : isValueYear(fact.valueYear) ? fact.valueYear : yearToConfirm(fact, readYear);

// the team’s ruling on #893: a return's value that follows no tax year (between two year columns)
// says so; "No year" would read as a miss. A statement-dated document keeps "No year".
export const NOT_TIED_WORDS = 'Not tied to a year';

const waitsForTaxYear = (fact: YearFact): boolean => BASIS_OFFSETS.has(fact.valueYearBasis ?? '') && followsTaxYear(fact);

const noYearWords = (fact: YearFact): string => (followsTaxYear(fact) ? NOT_TIED_WORDS : yearWords(fact.valueYear));

// Never the current year. A value waiting for its return's tax year says which year was read, or
// to check the tax year row when there is one.
export const factYearLine = (fact: YearFact, readYear: number | null = null, taxYearRowExists = true): string => {
  if (isYearlessField(fact.fieldName)) return yearWords(null);
  if (isValueYear(fact.valueYear)) return `Year ${fact.valueYear}`;
  const waiting = yearToConfirm(fact, readYear);
  if (waiting !== null) return `Year ${waiting} · ${TO_CONFIRM_WORDS}`;
  if (!waitsForTaxYear(fact)) return noYearWords(fact);
  return taxYearRowExists ? CHECK_TAX_YEAR_WORDS : NO_TAX_YEAR_READ_WORDS;
};

// Rows name their year only when the document's values are not all in one year, so a plain
// return doesn't repeat it on every row, and a two-year page's twin lines can be told apart.
// export const yearsDiffer = (facts: YearFact[], readYear: number | null = null): boolean =>
//   new Set(facts.map((fact) => yearWords(shownYear(fact, readYear)))).size > 1;
// ticket 1228: a name or the tax year itself has no year, so it never makes a page look like two years
export const yearsDiffer = (facts: YearFact[], readYear: number | null = null): boolean =>
  new Set(facts.filter((fact) => !isYearlessField(fact.fieldName)).map((fact) => yearWords(shownYear(fact, readYear)))).size > 1;

// With no year known, every row says "No year", so a value read as the year before would look the same
// as the one beside it. It says so itself (#642). A known year already tells them apart.
export const YEAR_BEFORE_WORDS = 'Year before';

// #1085: said once at the top of the review, never on each row (ui-standards Floor 9): values wait
// for a tax year that wasn't read, so their rows show no year yet.
export const TAX_YEAR_WAIT_WORDS = 'Tax year not read yet. Each line’s year shows once it is read.';
export const taxYearWaitLine = (listed: readonly YearFact[], readYear: number | null): string | null =>
  listed.some((fact) => !TAX_YEAR_FIELDS.includes(fact.fieldName) && waitsForTaxYear(fact) && shownYear(fact, readYear) === null)
    ? TAX_YEAR_WAIT_WORDS
    : null;

// "to confirm" and "check the tax year" are said once, in the opened value's detail, never on
// every row: a row still waiting for an unread tax year names no year
const yearPart = (fact: YearFact, showYear: boolean, readYear: number | null): string | null => {
  if (isYearlessField(fact.fieldName)) return null;
  const year = shownYear(fact, readYear);
  if (year === null && fact.valueYearBasis === VALUE_YEAR_BASES.PRIOR_YEAR) return YEAR_BEFORE_WORDS;
  if (!showYear || (year === null && waitsForTaxYear(fact))) return null;
  return year === null ? noYearWords(fact) : String(year);
};

// The answers table prints the line code in a column of its own, so a row's grey line carries only the year.
export const rowYearTag = yearPart;

export const rowTag =(fact: YearFact, showYear: boolean, readYear: number | null = null): string | null => {
  const parts = [lineTag(fact.fieldName), yearPart(fact, showYear, readYear)].filter(
    (part): part is string => part !== null,
  );
  return parts.length === 0 ? null : parts.join(' · ');
};

export const boxLabel = (fact: Pick<PaneFact, 'fieldName'>): string => {
  const { name, line } = factTitle(fact.fieldName);
  return line !== null && !name.startsWith('Line ') ? `${name}, line ${line}` : name;
};

export const shownValue = (fact: Pick<PaneFact, 'status' | 'editedValue' | 'extractedValue'>): string =>
  (fact.status === 'EDITED' ? fact.editedValue : fact.extractedValue) ?? '';

type ValueFact = Pick<PaneFact, 'fieldName' | 'status' | 'editedValue' | 'extractedValue'>;

export const factValue = (fact: ValueFact, revealed = false): string =>
  displayValue(shownValue(fact), fact.fieldName, revealed);

// #1203: what a row shows. An advisor's edit shows as typed; else the read's own outcome, so a printed
// No, a blank and an unreadable box never show alike, and a zero shows as its amount
const STATE_WORDS: ReadonlyMap<string, string> = new Map([['blank', 'Blank'], ['unreadable', 'Unreadable'], ['checked', 'Yes'], ['unchecked', 'No']]);
export const fieldValueShown = (fact: ValueFact & Pick<PaneFact, 'extractionState'>, revealed = false): string =>
  fact.status === 'EDITED' ? factValue(fact, revealed) : (STATE_WORDS.get(fact.extractionState ?? '') ?? factValue(fact, revealed));

// #1250 review P3: the client's field search shows a value as Check answers does; '—' for none
export const searchValueShown = (field: { status?: string | null; editedValue?: string | null; extractedValue?: string | null; extractionState?: string | null }): string =>
  (field.status === 'EDITED' ? field.editedValue : (STATE_WORDS.get(field.extractionState ?? '') ?? field.extractedValue)) || '—';

export const readAsLine = (fact: ValueFact, revealed = false): string =>
  `Read as ${displayValue(fact.extractedValue, fact.fieldName, revealed)}`;

// A SIN's edit field opens empty, so the number is never put in a field.
export const editorStartValue = (fact: ValueFact): string => (isSinFact(fact.fieldName) ? '' : shownValue(fact));

export const NOTHING_CHANGED = 'Nothing changed. Press A to approve.';

// An unchanged edit would be an approval on the server, so it is never sent.
export const editOutcome = (typed: string, fact: ValueFact): 'empty' | 'unchanged' | 'changed' => {
  const value = typed.trim();
  if (value === '') return 'empty';
  return value === shownValue(fact).trim() ? 'unchanged' : 'changed';
};

// An unchanged save closes the editor like Cancel, so the A that NOTHING_CHANGED asks for reaches the list.
export const editorAfterUnsent = (outcome: 'empty' | 'unchanged'): 'close' | 'stay' =>
  outcome === 'unchanged' ? 'close' : 'stay';

export const viewerPage = (fact: Pick<PaneFact, 'pageNumber'>): number | null =>
  Number.isInteger(fact.pageNumber) && (fact.pageNumber as number) >= 1 ? fact.pageNumber : null;

const isFraction = (value: number | null): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;

// Any missing or out-of-page part means no box, so nothing is outlined in the wrong place.
export const viewerBox = (fact: Pick<PaneFact, 'boxX' | 'boxY' | 'boxWidth' | 'boxHeight'>): ViewerBox | null => {
  const { boxX, boxY, boxWidth, boxHeight } = fact;
  if (!isFraction(boxX) || !isFraction(boxY) || !isFraction(boxWidth) || !isFraction(boxHeight)) return null;
  if (boxWidth === 0 || boxHeight === 0 || boxX + boxWidth > 1 || boxY + boxHeight > 1) return null;
  return { x: boxX, y: boxY, width: boxWidth, height: boxHeight };
};

// The guard clears any stamp it can't confirm, so a status with no stamp is not a decision.
export const isConfirmed = (fact: Pick<PaneFact, 'status' | 'reviewedAt'>): boolean =>
  fact.status !== 'PENDING' && fact.reviewedAt !== null && fact.reviewedAt !== '';

// Held values not yet confirmed come first; once confirmed they join the rest.
export const groupFacts = <TFact extends PaneFact>(facts: TFact[]) => {
  const checkFirst = facts.filter((fact) => isHeld(fact) && !isConfirmed(fact));
  const values = facts.filter((fact) => !(isHeld(fact) && !isConfirmed(fact)));
  return { checkFirst, values, order: [...checkFirst, ...values] };
};

// #891: counted by rows. A copy folded under a row is not a value of its own to decide.
export const paneCounts = (facts: PaneFact[]) => {
  const { listed } = paneRows(facts);
  const ready = new Set(readyOnLines(facts).ready.map((fact) => fact.id));
  return {
    total: listed.length,
    decided: listed.filter(isConfirmed).length,
    ready: listed.filter((fact) => ready.has(fact.id)).length,
  };
};

// What Approve all's message counts: the rows it approved, and the rows still to decide.
// export const bulkRowCounts = (decidedIds: readonly string[], latest: PaneFact[]): { approved: number; waiting: number } => {
//   const { listed } = paneRows(latest);
//   const decided = new Set(decidedIds);
//   return { approved: listed.filter((fact) => decided.has(fact.id)).length, waiting: listed.filter((fact) => fact.status === 'PENDING').length };
// };
// #1220: and of those still to decide, the ones skipped because nothing was read for them.
export const bulkRowCounts = (decidedIds: readonly string[], latest: PaneFact[]): { approved: number; waiting: number; skipped: number } => {
  const { listed } = paneRows(latest);
  const decided = new Set(decidedIds);
  const waiting = listed.filter((fact) => fact.status === 'PENDING');
  // return { approved: listed.filter((fact) => decided.has(fact.id)).length, waiting: waiting.length, skipped: waiting.filter(approvesNothing).length };
  // a SIN row is never Approve all's, so it is not one it skipped: the same rule as the route's count
  const skipped = waiting.filter((fact) => approvesNothing(fact) && !isSinFact(fact.fieldName));
  return { approved: listed.filter((fact) => decided.has(fact.id)).length, waiting: waiting.length, skipped: skipped.length };
};

export type PaneKeyAction = 'previous' | 'next' | 'approve' | 'edit' | 'reject' | 'close';

const PANE_KEYS: Record<string, PaneKeyAction> = {
  ArrowDown: 'next',
  ArrowUp: 'previous',
  a: 'approve',
  A: 'approve',
  e: 'edit',
  E: 'edit',
  Enter: 'edit',
  r: 'reject',
  R: 'reject',
};

// Keys work only while focus is in this pane and never while typing; Tab and Escape stay the browser's.
export const paneKeyAction = (event: {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  targetTag: string;
  targetEditable: boolean;
  editorOpen?: boolean;
  repeat?: boolean;
}): PaneKeyAction | null => {
  const tag = event.targetTag.toUpperCase();
  if (event.metaKey || event.ctrlKey || event.altKey || event.targetEditable) return null;
  // Focus can stay on the list while an editor is open, so typed letters must not decide anything.
  if (event.editorOpen === true) return event.key === 'Escape' ? 'close' : null;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return null;
  // Enter on a button presses that button.
  if (tag === 'BUTTON' && event.key === 'Enter') return null;
  const action = PANE_KEYS[event.key] ?? null;
  // A held key would decide value after value, held ones too; only the arrows repeat.
  if (event.repeat === true && action !== 'next' && action !== 'previous') return null;
  return action;
};

// Twenty theme tokens, so both themes follow the workspace. Fallbacks are the light values in sRGB.
// Status pills: step 12 text on step 3 tint (11 on 3 measured 4.44:1 green, 3.88:1 orange in light).
const PILL_TOKENS: Record<string, { hue: string; text: string; tint: string }> = {
  APPROVED: { hue: 'green', text: '#193b2d', tint: '#e6f6eb' },
  EDITED: { hue: 'orange', text: '#582d1d', tint: '#ffefd6' },
  REJECTED: { hue: 'red', text: '#641723', tint: '#feebec' },
};

export const pillColors = (status: string): { color: string; background: string } | null => {
  const tokens = PILL_TOKENS[status];
  if (tokens === undefined) return null;
  return {
    color: `var(--t-color-${tokens.hue}12, ${tokens.text})`,
    background: `var(--t-color-${tokens.hue}3, ${tokens.tint})`,
  };
};

export const PANE_COLORS = {
  // Error text: red 11 (red 9, the plain red, is 3.9:1 on white).
  errorText: 'var(--t-color-red11, #ce2c31)',
  // Text on the blue primary button: white in both themes (font-color-inverted turns dark in dark mode).
  onAccent: 'var(--t-font-color-on-accent, #ffffff)',
  // Button and input edges: gray 10 clears 3:1 in both themes (border-color-strong is 1.5:1).
  controlEdge: 'var(--t-color-gray10, #838383)',
  // A disabled button: tertiary text stays legible (about 2.8:1 light), and the strong border is dimmer than the edge.
  disabledText: 'var(--t-font-color-tertiary, #999999)',
  disabledEdge: 'var(--t-border-color-strong, #d6d6d6)',
} as const;

// An inline colour beats the browser's grey, so a native button that is off has to say so itself.
// The whole `border` is replaced: dropping a `borderColor` longhand on re-enable would also wipe the shorthand's colour.
export const withDisabled = (style: CSSProperties | undefined, disabled: boolean): CSSProperties =>
  disabled ? { ...style, color: PANE_COLORS.disabledText, border: `1px solid ${PANE_COLORS.disabledEdge}`, cursor: 'not-allowed' } : { ...style };

// Measured on the widget's own width, not the screen's. Phones and touch-only screens have no keys to press.
export const KEYS_HINT_HIDDEN_QUERY = '(max-width: 479px), (hover: none) and (pointer: coarse)';

export const showKeysHint = (matchMedia: ((query: string) => { matches: boolean }) | undefined): boolean => {
  if (typeof matchMedia !== 'function') return true;
  try {
    return !matchMedia(KEYS_HINT_HIDDEN_QUERY).matches;
  } catch {
    return true;
  }
};

export type FactGroup<TFact> = { key: 'check-first' | 'values'; heading: string; facts: TFact[] };

// The list's groups in order; an empty group is left out so no heading stands alone.
export const listGroups = <TFact extends PaneFact>(grouped: { checkFirst: TFact[]; values: TFact[] }): FactGroup<TFact>[] =>
  [
    { key: 'check-first' as const, heading: 'Check these first', facts: grouped.checkFirst },
    { key: 'values' as const, heading: 'Values', facts: grouped.values },
  ].filter((group) => group.facts.length > 0);

export const STATUS_WORDS: Record<string, string> = {
  APPROVED: 'Approved',
  EDITED: 'Edited',
  REJECTED: 'Rejected',
  PENDING: 'Not decided',
};

export const REFUSAL_WORDS: Record<string, string> = {
  no_member: 'Only a signed-in team member can decide values.',
  not_set_up: 'Reviews aren’t set up yet. An admin needs to add the review seal key.',
  not_found: 'This value is gone or you can’t see it. Reload the page.',
  too_many: 'Too many values to approve at once. Approve them in smaller groups.',
  no_value: 'There’s no amount to approve. Press Fix to type it, or to say it’s a line reference or blank on the page.',
  // stale_pane: 'The list changed while you were reading it. Check the new values, then approve again.',
  stale_pane: 'This list is out of date. Check the new rows, then approve again. If this keeps happening, reload the page.',
  refresh_failed: 'The list changed and couldn’t be refreshed. Reload the page.',
  not_allowed: 'Your role can view these values but not decide them. Ask an admin.',
  write_failed: 'Some values weren’t saved. Reload the page.',
  two_owners: 'This value is linked to both a person and a company. Unlink one, then decide it.',
  reason_required: 'Say why you’re rejecting it.',
  value_required: 'Type the new value.',
  too_long: 'That’s longer than 500 characters.',
  holds_sin: 'That looks like a SIN. WealFlow never keeps a SIN, so take it out and try again.',
  not_json: 'Something went wrong sending this. Try again.',
  unknown_action: 'Something went wrong sending this. Try again.',
  missing_fact: 'Something went wrong sending this. Try again.',
  missing_document: 'Something went wrong sending this. Try again.',
  missing_facts: 'Something went wrong sending this. Try again.',
};

export const bulkMessage = (approved: number, held: number): string => {
  const first = approved === 1 ? 'Approved 1.' : `Approved ${approved}.`;
  if (held === 0) return first;
  return `${first} ${held} held ${held === 1 ? 'value waits' : 'values wait'} for you.`;
};

export const historyLines = (
  fact: Pick<PaneFact, 'fieldName' | 'status' | 'readAt' | 'reviewedAt' | 'reviewerName' | 'extractedValue' | 'rejectReason'>,
  formatTime: (iso: string) => string,
  revealed = false,
): string[] => {
  const lines: string[] = [];
  if (fact.reviewedAt !== null && fact.status !== 'PENDING') {
    const who = fact.reviewerName ?? 'a team member';
    const what =
      fact.status === 'EDITED'
        ? `Edited by ${who}, from ${displayValue(fact.extractedValue, fact.fieldName, revealed)}`
        : fact.status === 'REJECTED'
          ? `Rejected by ${who}: ${fact.rejectReason ?? ''}`
          : `${STATUS_WORDS[fact.status] ?? fact.status} by ${who}`;
    lines.push(`${what} · ${formatTime(fact.reviewedAt)}`);
  } else if (fact.status !== 'PENDING') {
    lines.push(`${STATUS_WORDS[fact.status] ?? fact.status}, but who and when weren’t confirmed. Decide it again.`);
  }
  if (fact.readAt !== null) lines.push(`Read by WealFlow · ${formatTime(fact.readAt)}`);
  return lines;
};

// #788: a long document is read over several runs. While it is being read, the pane says how far.
export type ReadingProgress = { pagesRead: number; pageCount: number };

export const readingProgress = (document: {
  status?: unknown;
  pagesReadAt?: unknown;
  pageCount?: unknown;
  pageWords?: unknown;
}): ReadingProgress | null => {
  const { status, pagesReadAt, pageCount, pageWords } = document;
  const reading = status === 'PROCESSING' && (pagesReadAt === null || pagesReadAt === undefined || pagesReadAt === '');
  if (!reading || typeof pageCount !== 'number' || !Number.isInteger(pageCount) || pageCount < 1) return null;
  return { pagesRead: Math.min(Array.isArray(pageWords) ? pageWords.length : 0, pageCount), pageCount };
};

export const noValuesLine = (progress: ReadingProgress | null): string =>
  progress === null
    ? 'No values have been read from this document yet. They show here once reading finishes.'
    : `${progress.pagesRead} of ${progress.pageCount} ${progress.pageCount === 1 ? 'page' : 'pages'} read so far. Values show here once reading finishes.`;
