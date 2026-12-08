import { isSinFact, isUnknownLabelRow } from '../review/facts-pane-model.ts';
import { isSettledBlank } from '../review/line-rows.ts';
import { holdsSin } from '../sin-gate/holds-sin.ts';
// import { chip, filled, isReviewed, matchesAsked, NO_REVIEWED_VALUE, type PersonFact, screened, toValue } from './client-values.ts';
import { chip, filled, isReviewed, matchesAsked, NO_REVIEWED_VALUE, type PersonFact, screened, type SourceKind, sourceOf, toValue } from './client-values.ts';
// import { splitYear } from './field-words.ts';
import { yearAsked } from './field-words.ts';

// The answer Twenty's AI chat gets when it compares clients on one reviewed value. It reads as the
// advisor who asked, and only values an advisor reviewed rank, each with where it was printed.

export const DEFAULT_LIMIT = 10;
export const MAX_LIMIT = 25;
// #1256: at most this many rankings in one answer (one per value and source)
export const MAX_GROUPS = 4;

export type PortfolioFact = PersonFact & { personId: string | null };

export type ClientPortfolioDependencies = {
  // Undefined when the read was refused or failed. `complete` is false when the read stopped early.
  listFactsAsCaller: (asked: { field: string; year?: number }) => Promise<{ facts: PortfolioFact[]; complete: boolean } | undefined>;
  // Names by person id. Undefined when they could not be read: clients then show without a name.
  namesAsCaller: (personIds: readonly string[]) => Promise<Map<string, string> | undefined>;
  // Undefined when the app has no key: then no value counts as reviewed.
  sealKey: string | undefined;
};

export type RankedClient = {
  rank: number;
  client: string;
  clientChip: string;
  title: string;
  value: string;
  amount: number;
  year: number | null;
  factChip: string;
  documentChip: string | null;
  // #1256: which ranking the row is in. A filed and an assessed value never rank together, and
  // two different values (a limit and a room) never either; rank counts within the ranking.
  ranking: string;
  source: SourceKind;
  sourceWords: string;
  document: string | null;
  documentTaxYear: number | null;
  yearNote?: string;
};

// export type ClientPortfolioAnswer =
//   | { ok: true; ranked: RankedClient[]; clientsCompared: number; pendingCount: number; notNumeric: number; allRead: boolean; say?: string }
export type ClientPortfolioAnswer =
  | { ok: true; ranked: RankedClient[]; rankings: string[]; clientsCompared: number; pendingCount: number; notNumeric: number; allRead: boolean; say?: string; note?: string }
  | { ok: false; code: 'no_member' | 'missing_field' | 'read_failed'; say: string };

const REFUSALS = {
  no_member: 'Only a signed-in team member can read client values.',
  missing_field: 'Say which value to compare, for example total income or a line number.',
  read_failed: 'The values could not be read. Try again.',
} as const;

const refuse = (code: keyof typeof REFUSALS): ClientPortfolioAnswer => ({ ok: false, code, say: REFUSALS[code] });

// An amount as a form prints it: a dollar sign, commas, cents, brackets or a minus for a loss.
export const amountOf = (text: string): number | undefined => {
  const trimmed = text.trim();
  if (!/^[(−-]?\s*\$?\s*\d[\d,]*(\.\d+)?\s*\)?$/.test(trimmed)) return undefined;
  const negative = /^[(−-]/.test(trimmed);
  const digits = Number(trimmed.replace(/[^0-9.]/g, ''));
  return Number.isFinite(digits) ? (negative ? -digits : digits) : undefined;
};

export const answerClientPortfolio = async ({
  input,
  context,
  dependencies,
}: {
  input: unknown;
  context: unknown;
  dependencies: ClientPortfolioDependencies;
}): Promise<ClientPortfolioAnswer> => {
  // Without both, Twenty runs the function with the app's own access, which reads every record.
  const caller = (context ?? {}) as { workspaceMemberId?: unknown; userWorkspaceId?: unknown };
  if (!filled(caller.workspaceMemberId) || !filled(caller.userWorkspaceId)) return refuse('no_member');

  const asked = (input ?? {}) as { field?: unknown; year?: unknown; order?: unknown; limit?: unknown };
  // const field = filled(asked.field) ? asked.field.trim() : '';
  // if (field === '') return refuse('missing_field');
  // const year = Number.isSafeInteger(asked.year) ? (asked.year as number) : undefined;
  // #1256 follow-up (review P2-1): a year typed into the words is the year asked, unless one is passed
  // const typed = splitYear(filled(asked.field) ? asked.field.trim() : '');
  // const field = typed.field;
  // if (field === '') return refuse('missing_field');
  // const year = Number.isSafeInteger(asked.year) ? (asked.year as number) : typed.year;
  // #1256 re-review of #1260: a year in the words wins over a different one passed, and is said.
  // Two years in the words rank each client's latest value, as when no year is asked, and say so.
  const typed = yearAsked(filled(asked.field) ? asked.field.trim() : '', Number.isSafeInteger(asked.year) ? (asked.year as number) : undefined);
  const field = typed.field;
  if (field === '') return refuse('missing_field');
  const year = typed.year;
  const note = typed.years.length > 1 ? { note: `The words name more than one year (${typed.years.join(', ')}); each client is ranked on their latest value. Ask one year at a time to rank a year.` } : typed.yearNote === undefined ? {} : { note: typed.yearNote };
  const lowest = asked.order === 'lowest';
  const limit = Number.isSafeInteger(asked.limit) ? Math.min(MAX_LIMIT, Math.max(1, asked.limit as number)) : DEFAULT_LIMIT;

  const read = await dependencies.listFactsAsCaller({ field, ...(year === undefined ? {} : { year }) });
  if (read === undefined) return refuse('read_failed');

  // #1026: an unknown row's name says only where it was printed, so no two clients' rows compare under it
  const matching = read.facts.filter((fact) => fact.personId !== null && !isUnknownLabelRow(fact.fieldName) && matchesAsked(fact, field, year));
  const reviewed = (fact: PersonFact) => isReviewed(fact, dependencies.sealKey);
  const pendingCount = matching.filter((fact) => fact.status !== 'REJECTED' && !reviewed(fact) && !isSettledBlank(fact)).length;

  // let notNumeric = 0;
  // // One value per client: the latest year, or the year asked; the higher one if a year holds two.
  // const best = new Map<string, { fact: PortfolioFact; amount: number }>();
  // for (const fact of matching.filter(reviewed).filter((one) => !isSinFact(one.fieldName))) {
  //   const shown = toValue(fact);
  //   if (shown.value === '' || holdsSin(shown.value)) continue;
  //   const amount = amountOf(shown.value);
  //   if (amount === undefined) { notNumeric += 1; continue; }
  //   const personId = fact.personId as string;
  //   const current = best.get(personId);
  //   const newer = current === undefined || (fact.valueYear ?? 0) > (current.fact.valueYear ?? 0);
  //   const sameYear = current !== undefined && (fact.valueYear ?? 0) === (current.fact.valueYear ?? 0);
  //   if (newer || (sameYear && amount > current.amount)) best.set(personId, { fact, amount });
  // }
  //
  // const names = best.size ? await dependencies.namesAsCaller([...best.keys()]) : new Map<string, string>();
  // const rows = [...best.entries()]
  //   .sort(([, left], [, right]) => (lowest ? left.amount - right.amount : right.amount - left.amount))
  //   .slice(0, limit)
  //   .map(([personId, { fact, amount }], index): RankedClient => {
  //     const shown = toValue(fact);
  //     const client = screened(names?.get(personId) ?? '', 'Client').trim() || 'Client';
  //     return {
  //       rank: index + 1,
  //       client,
  //       clientChip: chip('person', personId, client),
  //       title: shown.title,
  //       value: shown.value,
  //       amount,
  //       year: fact.valueYear,
  //       factChip: shown.factChip,
  //       documentChip: shown.documentChip,
  //     };
  //   });
  //
  // const allRead = read.complete;
  // return rows.length === 0
  //   ? { ok: true, ranked: rows, clientsCompared: 0, pendingCount, notNumeric, allRead, say: NO_REVIEWED_VALUE }
  //   : { ok: true, ranked: rows, clientsCompared: best.size, pendingCount, notNumeric, allRead };
  let notNumeric = 0;
  // #1256: one value per client in each ranking: the latest year, or the year asked; the higher one
  // if a year holds two. A ranking is one value from one source, so a filed T1 amount and an
  // assessed NOA amount for the same year are never one number.
  const best = new Map<string, Map<string, { fact: PortfolioFact; amount: number }>>();
  for (const fact of matching.filter(reviewed).filter((one) => !isSinFact(one.fieldName))) {
    const shown = toValue(fact);
    if (shown.value === '' || holdsSin(shown.value)) continue;
    const amount = amountOf(shown.value);
    if (amount === undefined) { notNumeric += 1; continue; }
    const personId = fact.personId as string;
    const key = `${sourceOf(fact)}|${fact.fieldName}`;
    const ranking = best.get(key) ?? new Map<string, { fact: PortfolioFact; amount: number }>();
    best.set(key, ranking);
    const current = ranking.get(personId);
    const newer = current === undefined || (fact.valueYear ?? 0) > (current.fact.valueYear ?? 0);
    const sameYear = current !== undefined && (fact.valueYear ?? 0) === (current.fact.valueYear ?? 0);
    if (newer || (sameYear && amount > current.amount)) ranking.set(personId, { fact, amount });
  }

  // the rankings with the most clients first
  const rankings = [...best.entries()].sort(([leftKey, left], [rightKey, right]) => right.size - left.size || leftKey.localeCompare(rightKey)).slice(0, MAX_GROUPS);
  const people = [...new Set(rankings.flatMap(([, ranking]) => [...ranking.keys()]))];
  const names = people.length ? await dependencies.namesAsCaller(people) : new Map<string, string>();
  const rows = rankings.flatMap(([, ranking]) =>
    [...ranking.entries()]
      .sort(([, left], [, right]) => (lowest ? left.amount - right.amount : right.amount - left.amount))
      .slice(0, limit)
      .map(([personId, { fact, amount }], index): RankedClient => {
        const shown = toValue(fact);
        const client = screened(names?.get(personId) ?? '', 'Client').trim() || 'Client';
        return {
          rank: index + 1,
          client,
          clientChip: chip('person', personId, client),
          title: shown.title,
          value: shown.value,
          amount,
          year: fact.valueYear,
          factChip: shown.factChip,
          documentChip: shown.documentChip,
          ranking: `${shown.title}, ${shown.sourceWords}`,
          source: shown.source,
          sourceWords: shown.sourceWords,
          document: shown.document,
          documentTaxYear: shown.documentTaxYear,
          ...(shown.yearNote === undefined ? {} : { yearNote: shown.yearNote }),
        };
      }),
  );

  const allRead = read.complete && best.size <= MAX_GROUPS;
  const rankingNames = [...new Set(rows.map((row) => row.ranking))];
  const clientsCompared = people.length;
  return rows.length === 0
    ? { ok: true, ranked: rows, rankings: rankingNames, clientsCompared: 0, pendingCount, notNumeric, allRead, say: NO_REVIEWED_VALUE, ...note }
    : { ok: true, ranked: rows, rankings: rankingNames, clientsCompared, pendingCount, notNumeric, allRead, ...note };
};
