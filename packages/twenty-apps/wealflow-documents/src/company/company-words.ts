// No server imports here (types only): the company box bundles this file into the browser.
// #972: every sentence the company box says, in one place, so each refusal and note has plain words.
import type { CompanyMatchesResponse, ConfirmCompanyResponse, ConfirmNote } from './handle-company-request.ts';
import type { CompanyMatch, MatchLabel } from './match-company.ts';
// browser-safe: that file imports types only
import { dayWords } from '../person-from-documents/attach-words.ts';

type RefusalCode = Extract<CompanyMatchesResponse, { ok: false }>['code'] | Extract<ConfirmCompanyResponse, { ok: false }>['code'];

export type CompanyWords = { title: string; body: string };

type Kind = { on: string; the: string; is: string };

const KINDS: Readonly<Record<string, Kind>> = {
  T2: { on: 'on this T2', the: 'the T2', is: 'is' },
  CORPORATE_FINANCIALS: { on: 'on these statements', the: 'the statements', is: 'are' },
};
const ANY_KIND: Kind = { on: 'on this document', the: 'the document', is: 'is' };
export const companyKind = (documentFamily: string | null | undefined): Kind => KINDS[documentFamily ?? ''] ?? ANY_KIND;

// What is wrong, then what to do. Nothing was written in any of these but link_unknown.
export const COMPANY_REFUSAL_WORDS: Readonly<Record<RefusalCode, CompanyWords>> = {
  no_member: { title: 'You’re signed out', body: 'Sign in again, then come back to this document.' },
  bad_request: { title: 'That didn’t go through', body: 'Nothing was saved. Reload the page and try again.' },
  not_found: { title: 'This document can’t be found', body: 'It may have been removed, or you may not have access. Reload the page.' },
  not_company_document: { title: 'Not a company’s document', body: 'Only a T2 or a company’s financial statements go onto a company.' },
  too_many: { title: 'Too many values to check', body: 'This document has more values than can be checked at once. Tell your admin.' },
  not_allowed: { title: 'Your role can’t link companies', body: 'Ask an admin to link this one, or to change your role.' },
  still_reading: { title: 'Still being read', body: 'This document is still being read. Come back when it says Ready.' },
  already_linked: { title: 'Already linked to a company', body: 'Someone linked this document a moment ago. Reload to see which company.' },
  values_conflict: { title: 'Two approved values disagree', body: 'The company name, business number or year end is read two ways. Check the values first.' },
  no_name: { title: 'No approved company name', body: 'Approve the company name in the values first, then press Check again.' },
  company_not_found: { title: 'That company can’t be found', body: 'It may have been removed. Pick another company.' },
  business_number_on_file: { title: 'A company already has this business number', body: 'Link the document to that company instead. Reload to see it listed.' },
  too_many_companies: { title: 'Too many companies to check', body: 'The business number couldn’t be checked against every company, so nothing was created. Tell your admin.' },
  already_confirmed: { title: 'Someone else is linking this document', body: 'Reload in a moment to see which company it went to.' },
  link_unknown: { title: 'The company was created, but check the document', body: 'We couldn’t confirm the document was linked. Reload before you try again, so the company isn’t created twice.' },
  write_failed: { title: 'Nothing was saved', body: 'The save didn’t go through. Try again.' },
};

// A code this file has no words for (a newer server) still gets a true sentence.
const UNKNOWN_REFUSAL: CompanyWords = { title: 'That didn’t go through', body: 'Nothing was saved. Reload the page and try again.' };
export const companyRefusalWords = (code: string | undefined): CompanyWords =>
  (COMPANY_REFUSAL_WORDS as Readonly<Record<string, CompanyWords>>)[code ?? ''] ?? UNKNOWN_REFUSAL;

export const MATCH_LABEL_WORDS: Readonly<Record<MatchLabel, string>> = {
  same_business_number: 'Same business number',
  same_name: 'Same name',
  similar_name: 'Similar name',
};

// Only a shared business number is strong; a name alone is the advisor's call.
export const matchTagColor = (label: MatchLabel): 'green' | 'orange' => (label === 'same_business_number' ? 'green' : 'orange');

// The line beside a match: what differs, so a same-number company with another name is not linked blind.
export const matchNoteWords = (match: Pick<CompanyMatch, 'label' | 'nameDiffers' | 'businessNumberDiffers'>): string => {
  if (match.businessNumberDiffers) return 'Different business number on file';
  if (match.label === 'same_business_number' && match.nameDiffers) return 'Different name on file';
  return '';
};

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

// The line above the matches. Nothing is linked until the advisor chooses, and it says so.
export const companyIntroWords = ({
  family,
  name,
  hasBusinessNumber,
  matches,
  complete,
}: {
  family: string | null | undefined;
  name: string | null;
  hasBusinessNumber: boolean;
  matches: number;
  complete: boolean;
}): string => {
  const kind = companyKind(family);
  // a name ending in "Ltd." takes no second full stop
  const named = name === null ? `No company name is approved ${kind.on} yet.` : `Company name ${kind.on}: ${name}${name.endsWith('.') ? '' : '.'}`;
  if (matches > 0) return `${named} ${count(matches, 'of your companies fits', 'of your companies fit')}. Nothing is linked until you choose.`;
  const nobody = complete ? 'No company' : 'None of the companies that were compared';
  // a compare that did not run is never worded as one that found nothing
  if (hasBusinessNumber && name !== null) return `${named} ${nobody} has this business number or this name.`;
  if (hasBusinessNumber) return `${named} ${nobody} has this business number.`;
  if (name !== null) return `${named} ${nobody} has this name. No business number is approved ${kind.on}, so numbers weren’t compared.`;
  return `${named} Approve the company name or business number to see which company it fits.`;
};

// What a new company starts with. The business number is never sent to the screen, so it is named, not shown.
export const newCompanyRows = ({ family, name, hasBusinessNumber, taxYearEnd }: { family: string | null | undefined; name: string; hasBusinessNumber: boolean; taxYearEnd: string | null }): string[][] => {
  const kind = companyKind(family);
  return [
    ['Name', name],
    ['Business number', hasBusinessNumber ? `As approved ${kind.on}` : 'Stays empty'],
    ['Year end', taxYearEnd === null ? 'Stays empty' : dayWords(taxYearEnd)],
  ];
};

const UNREADABLE_WORDS: Readonly<Record<string, string>> = { business_number: 'business number', tax_year_end: 'year end', name: 'name' };

// An approved value that can't be read is left out of a create or fill; the box says which.
export const unreadableWords = (family: string | null | undefined, unreadable: readonly string[]): CompanyWords | undefined => {
  if (unreadable.length === 0) return undefined;
  const fields = unreadable.map((field) => UNREADABLE_WORDS[field] ?? 'value');
  return {
    title: `The approved ${fields.join(' and ')} can’t be read`,
    body: `It is left out of the company. Correct it in the values ${companyKind(family).on}, then press Check again.`,
  };
};

const NOTE_WORDS: Readonly<Record<ConfirmNote, string>> = {
  business_number_differs: 'The company keeps its own business number; this document shows a different one.',
  business_number_on_other_company: 'The business number wasn’t added: another company already has it.',
  company_not_updated: 'The year end or business number couldn’t be filled in. Open the company to add them.',
};

export const companyNotesWords = (notes: readonly ConfirmNote[]): string => notes.map((note) => NOTE_WORDS[note]).join(' ');

// Set by the automatic step (#994): the box says plainly that nobody chose this company.
export const AUTOMATIC_WORDS: Readonly<Record<string, string>> = {
  AUTO_ATTACHED: 'Attached to company automatically',
  AUTO_CREATED: 'New company made automatically',
};
// A link on the name alone says so (#1051), so the advisor knows no number backed it.
export const BY_NAME_WORDS = 'Attached to company by name';
export const automaticWords = (setBy: string | null | undefined, attachOutcome?: string | null): string | undefined =>
  setBy === 'AUTO_ATTACHED' && attachOutcome === 'attached_by_name' ? BY_NAME_WORDS : AUTOMATIC_WORDS[setBy ?? ''];

export const MOVE_WORDS = 'Wrong company? Change the Company field on this document.';

export const companySavedTitleWords = (family: string | null | undefined, name: string | null, created: boolean): string => {
  const kind = companyKind(family);
  const subject = kind.the.charAt(0).toUpperCase() + kind.the.slice(1);
  if (name === null || name === '') return `${subject} ${kind.is} linked to a company`;
  return created ? `${name} was created, and ${kind.the} linked to it` : `${subject} ${kind.is} linked to ${name}`;
};
