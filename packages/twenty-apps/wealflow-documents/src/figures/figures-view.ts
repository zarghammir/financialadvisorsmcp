import type { FigureColumn, FigureSource, FiguresAnswer, WaitingBasis } from './profile-figures.ts';

// No server imports here: the Figures tab bundles this file into the browser.

const DOLLARS = new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD', currencyDisplay: 'narrowSymbol', minimumFractionDigits: 0, maximumFractionDigits: 0 });
const DOLLARS_AND_CENTS = new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD', currencyDisplay: 'narrowSymbol', minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const moneyWords = (cents: number): string => (cents % 100 === 0 ? DOLLARS : DOLLARS_AND_CENTS).format(cents / 100);

// Before a document's year is approved, where a value's year comes from (#642), in the fact object's own words (CR-1 P3 on #1055).
export const WAITING_WORDS: Record<WaitingBasis, string> = {
  NEXT_YEAR: 'Year after',
  DOCUMENT: 'This document’s year',
  PRIOR_YEAR: 'Year before',
  NONE: 'No year',
};

export const columnWords = (column: FigureColumn): string => ('year' in column ? String(column.year) : WAITING_WORDS[column.basis]);

const listed = (words: string[]): string =>
  words.length <= 1 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;

export const sourceWords = (source: Pick<FigureSource, 'columns' | 'approved' | 'read'>): string => {
  const counts = [
    ...(source.approved > 0 ? [`${source.approved} approved`] : []),
    ...(source.read > 0 ? [`${source.read} not yet approved`] : []),
  ];
  return [listed(source.columns.map(columnWords)), ...counts].filter((part) => part !== '').join(' · ');
};

export const REFUSAL_WORDS: Record<Extract<FiguresAnswer, { ok: false }>['code'] | 'failed', string> = {
  no_member: 'Only a signed-in team member can see a client’s figures.',
  bad_request: 'Open this from a person’s or a company’s page.',
  read_failed: 'Nothing was changed. Check your connection, then try again.',
  failed: 'Nothing was changed. Check your connection, then try again.',
};

export const isFiguresAnswer = (value: unknown): value is FiguresAnswer =>
  typeof value === 'object' && value !== null && (((value as { ok?: unknown }).ok === true && Array.isArray((value as { sections?: unknown }).sections)) || (value as { ok?: unknown }).ok === false);
