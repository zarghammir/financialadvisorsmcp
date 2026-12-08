import { type PersonFact } from '../client-values/client-values.ts';
import { isValueYear, VALUE_YEAR_BASES } from '../fact-year/value-year.ts';
import { isSinFact, shownValue } from '../review/facts-pane-model.ts';
import { BLANK_STATE, isSettledBlank } from '../review/line-rows.ts';
import { isSealedDecision } from '../review/review-seal.ts';
import { holdsSin } from '../sin-gate/holds-sin.ts';
import SETTINGS_FILE from './figure-settings.json' with { type: 'json' };

// #1049: the figures a person's or a company's page shows, from facts already stored; README,
// "Figures on a profile". One engine; each document family is an entry in figure-settings.json.

export type FigureSubject = 'person' | 'company';

export type FigureSetting = { label: string; line: string | null; field?: string; fieldStart?: string };

export type FamilySetting = { family: string; subject: FigureSubject; title: string; figures: FigureSetting[] };

export type FigureFact = PersonFact & { holdReason: string | null };

export type FigureCell =
  | { kind: 'shown'; cents: number; approved: boolean }
  // read, but not as a figure the page may show: the document's Review has it
  | { kind: 'held' }
  // two values for one column give two different amounts
  | { kind: 'differs' }
  | { kind: 'none' };

export type FigureRow = { label: string; line: string | null; cells: FigureCell[] };

// A value's column: its year once approved; before that, where its year will come from (#642), so a
// prior-year column never stands in for the document's own year.
export type WaitingBasis = 'NEXT_YEAR' | 'DOCUMENT' | 'PRIOR_YEAR' | 'NONE';
export type FigureColumn = { year: number } | { basis: WaitingBasis };

export type FigureSource = {
  documentId: string;
  documentName: string;
  columns: FigureColumn[];
  approved: number;
  read: number;
  toCheck: number;
};

export type FigureSection = {
  family: string;
  title: string;
  // known years newest first, then the columns still waiting for a year
  columns: FigureColumn[];
  rows: FigureRow[];
  sources: FigureSource[];
};

export type FiguresAnswer =
  | { ok: true; sections: FigureSection[]; complete: boolean }
  | { ok: false; code: 'no_member' | 'bad_request' | 'read_failed' };

const SUBJECTS: readonly FigureSubject[] = ['person', 'company'];
const FIELD = /^[a-z0-9_]+\.[a-z0-9_]+$/;
// a return's line or a slip's box: T4 box 14 is two digits
const LINE = /^[0-9]{2,5}$/;
// After a T1 line's code only its own name may follow; ".on_<form>" (a copy another page prints) never does.
const LINE_NAME_TAIL = /^(?:_[a-z0-9_]+)?$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const filledText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';

const readFigure = (raw: unknown, where: string): FigureSetting => {
  if (!isRecord(raw) || !filledText(raw.label)) throw new Error(`${where}: a figure needs a label`);
  if (raw.line !== null && !(typeof raw.line === 'string' && LINE.test(raw.line))) throw new Error(`${where}: line is a printed code or null`);
  const exact = typeof raw.field === 'string' && FIELD.test(raw.field);
  const start = typeof raw.fieldStart === 'string' && FIELD.test(raw.fieldStart);
  if (exact === start) throw new Error(`${where}: give field or fieldStart, exactly one`);
  const figure = { label: raw.label as string, line: raw.line as string | null };
  return exact ? { ...figure, field: raw.field as string } : { ...figure, fieldStart: raw.fieldStart as string };
};

// A typo here would show an empty block with no error, so the settings are checked when loaded.
export const readFigureSettings = (file: unknown): FamilySetting[] => {
  if (!isRecord(file) || !Array.isArray(file.families)) throw new Error('figure settings: families is a list');
  const families = file.families.map((raw, index): FamilySetting => {
    const where = `figure settings, family ${index + 1}`;
    if (!isRecord(raw) || !filledText(raw.family) || !filledText(raw.title)) throw new Error(`${where}: needs family and title`);
    if (!SUBJECTS.includes(raw.subject as FigureSubject)) throw new Error(`${where}: subject is person or company`);
    if (!Array.isArray(raw.figures) || raw.figures.length === 0) throw new Error(`${where}: needs figures`);
    return {
      family: raw.family,
      subject: raw.subject as FigureSubject,
      title: raw.title,
      figures: raw.figures.map((figure, row) => readFigure(figure, `${where}, figure ${row + 1}`)),
    };
  });
  const names = families.map(({ family }) => family);
  if (new Set(names).size !== names.length) throw new Error('figure settings: a family is listed twice');
  return families;
};

export const FIGURE_FAMILIES = readFigureSettings(SETTINGS_FILE);

export const familiesFor = (subject: FigureSubject, families: FamilySetting[] = FIGURE_FAMILIES): FamilySetting[] =>
  families.filter((family) => family.subject === subject);

export const matchesFigure = (figure: FigureSetting, fieldName: string): boolean =>
  figure.field !== undefined
    ? fieldName === figure.field
    : figure.fieldStart !== undefined && fieldName.startsWith(figure.fieldStart) && LINE_NAME_TAIL.test(fieldName.slice(figure.fieldStart.length));

// What the read asks Twenty for; matchesFigure then keeps only exact matches (LIKE's "_" matches any letter).
export const figureQuery = (families: FamilySetting[]): { exact: string[]; starts: string[] } => {
  const figures = families.flatMap((family) => family.figures);
  return {
    exact: [...new Set(figures.flatMap((figure) => (figure.field === undefined ? [] : [figure.field])))],
    starts: [...new Set(figures.flatMap((figure) => (figure.fieldStart === undefined ? [] : [figure.fieldStart])))],
  };
};

// Stored amounts read "-1234.00"; an advisor's edit may carry commas, a dollar sign or whole dollars.
export const amountCents = (value: string): number | null => {
  const match = /^(-?)\$?([0-9]{1,13})(?:\.([0-9]{1,2}))?$/.exec(value.replace(/[\s,]/g, ''));
  if (match === null) return null;
  const cents = Number(match[2]) * 100 + Number((match[3] ?? '0').padEnd(2, '0'));
  return match[1] === '-' && cents !== 0 ? -cents : cents;
};

type Judged = { kind: 'approved' | 'read'; cents: number } | { kind: 'held' };

// Undefined: not a figure at all (turned down, found blank on the form, or the SIN).
export const judgeFact = (fact: FigureFact, sealKey: string | undefined): Judged | undefined => {
  if (fact.status === 'REJECTED' || isSettledBlank(fact) || isSinFact(fact.fieldName)) return undefined;
  const value = shownValue(fact);
  const cents = holdsSin(value) ? null : amountCents(value);
  // Only the review route's seal makes a value approved (#750); a status written around it is held.
  if (isSealedDecision(fact.id, fact, sealKey)) return cents === null ? { kind: 'held' } : { kind: 'approved', cents };
  const clean = fact.status === 'PENDING' && !filledText(fact.holdReason) && fact.extractionState !== BLANK_STATE;
  return clean && cents !== null ? { kind: 'read', cents } : { kind: 'held' };
};

const WAITING_ORDER: readonly WaitingBasis[] = ['NEXT_YEAR', 'DOCUMENT', 'PRIOR_YEAR', 'NONE'];

export const columnOf = (fact: Pick<FigureFact, 'valueYear' | 'valueYearBasis'>): FigureColumn => {
  if (isValueYear(fact.valueYear)) return { year: fact.valueYear };
  const basis = fact.valueYearBasis;
  return basis === VALUE_YEAR_BASES.NEXT_YEAR || basis === VALUE_YEAR_BASES.DOCUMENT || basis === VALUE_YEAR_BASES.PRIOR_YEAR ? { basis } : { basis: 'NONE' };
};

const columnKey = (column: FigureColumn): string => ('year' in column ? `year:${column.year}` : `basis:${column.basis}`);

const columnOrder = (left: FigureColumn, right: FigureColumn): number => {
  if ('year' in left) return 'year' in right ? right.year - left.year : -1;
  return 'year' in right ? 1 : WAITING_ORDER.indexOf(left.basis) - WAITING_ORDER.indexOf(right.basis);
};

const sortedColumns = (columns: FigureColumn[]): FigureColumn[] =>
  [...new Map(columns.map((column) => [columnKey(column), column])).values()].sort(columnOrder);

const NAMELESS_DOCUMENT = 'Document';

type Placed = { fact: FigureFact; figure: number; column: string; judged: Judged };

const cellOf = (placed: Placed[], waiting: boolean): { cell: FigureCell; differing: Placed[] } => {
  if (placed.length === 0) return { cell: { kind: 'none' }, differing: [] };
  // Before their years are approved, two documents' "this document's year" may be two different years:
  // never one figure, never "Differs". Approving each document's year moves them to their own column.
  if (waiting && new Set(placed.map(({ fact }) => fact.documentId)).size > 1) return { cell: { kind: 'held' }, differing: placed };
  const settle = (kind: 'approved' | 'read'): { cell: FigureCell; differing: Placed[] } | undefined => {
    const found = placed.filter((entry) => entry.judged.kind === kind);
    const amounts = new Set(found.map((entry) => (entry.judged as { cents: number }).cents));
    if (amounts.size === 0) return undefined;
    if (amounts.size > 1) return { cell: { kind: 'differs' }, differing: found };
    return { cell: { kind: 'shown', cents: [...amounts][0], approved: kind === 'approved' }, differing: [] };
  };
  // an advisor's approval settles a column, whatever an unreviewed read says
  return settle('approved') ?? settle('read') ?? { cell: { kind: 'held' }, differing: [] };
};

export const buildSection = (family: FamilySetting, facts: FigureFact[], sealKey: string | undefined): FigureSection | undefined => {
  const placed: Placed[] = [];
  for (const fact of facts) {
    const figure = family.figures.findIndex((setting) => matchesFigure(setting, fact.fieldName));
    if (figure === -1) continue;
    const judged = judgeFact(fact, sealKey);
    if (judged !== undefined) placed.push({ fact, figure, column: columnKey(columnOf(fact)), judged });
  }
  if (placed.length === 0) return undefined;

  const columns = sortedColumns(placed.map(({ fact }) => columnOf(fact)));
  const differing = new Set<Placed>();
  const rows = family.figures
    .map((setting, figure): FigureRow => ({
      label: setting.label,
      line: setting.line,
      cells: columns.map((column) => {
        const key = columnKey(column);
        const settled = cellOf(placed.filter((entry) => entry.figure === figure && entry.column === key), !('year' in column));
        for (const entry of settled.differing) differing.add(entry);
        return settled.cell;
      }),
    }))
    .filter((row) => row.cells.some((cell) => cell.kind !== 'none'));

  const byDocument = new Map<string, FigureSource>();
  for (const entry of placed) {
    const { documentId, documentName } = entry.fact;
    if (documentId === null) continue;
    const source = byDocument.get(documentId) ?? {
      documentId,
      documentName: documentName === null || holdsSin(documentName) ? NAMELESS_DOCUMENT : documentName,
      columns: [],
      approved: 0,
      read: 0,
      toCheck: 0,
    };
    source.columns.push(columnOf(entry.fact));
    if (entry.judged.kind === 'held' || differing.has(entry)) source.toCheck += 1;
    else if (entry.judged.kind === 'approved') source.approved += 1;
    else source.read += 1;
    byDocument.set(documentId, source);
  }
  const sources = [...byDocument.values()]
    .map((source) => ({ ...source, columns: sortedColumns(source.columns) }))
    .sort((left, right) => columnOrder(left.columns[0], right.columns[0]) || left.documentName.localeCompare(right.documentName));

  return { family: family.family, title: family.title, columns, rows, sources };
};

export const buildSections = (families: FamilySetting[], facts: FigureFact[], sealKey: string | undefined): FigureSection[] =>
  families.flatMap((family) => buildSection(family, facts, sealKey) ?? []);
