import { UUID } from '../review/review-decision.ts';
import { businessNumberRoot, type CompanyCandidate, type CompanyMatch, findCompanyMatches } from './match-company.ts';
import { type ConfirmKind } from './role-may-confirm-company.ts';
import { isCompanyFamily } from './company-families.ts';
import { type CompanySourceFact, type DecidedCompany, decidedCompany } from './t2-company-values.ts';

export type CompanyDocument = { id: string; documentFamily: string | null; status: string | null; companyId: string | null };

export type CompanyRecord = CompanyCandidate & { taxYearEnd: string | null };

export type CompanyList = { companies: CompanyRecord[]; complete: boolean };

export type NewCompany = { name: string; businessNumber: string | null; taxYearEnd: string | null };

export type CompanyPatch = { businessNumber?: string; taxYearEnd?: string };

export type CompanyRequestDependencies = {
  callerMayConfirm: (kind: ConfirmKind) => Promise<boolean>;
  // Reads run as the caller, so what they can't see is refused like what isn't there.
  loadDocumentAsCaller: (documentId: string) => Promise<CompanyDocument | undefined>;
  listCompanyFactsAsCaller: (documentId: string) => Promise<{ facts: CompanySourceFact[]; complete: boolean } | undefined>;
  listCompaniesAsCaller: () => Promise<CompanyList>;
  loadCompanyAsCaller: (companyId: string) => Promise<CompanyRecord | undefined>;
  // Every company, seen or not: a number on file is on file.
  listCompaniesAsApplication: () => Promise<CompanyList>;
  // One update filtered on no company and no confirm yet; true only for the one caller that got the row.
  claimDocument: (documentId: string, actorId: string, at: string) => Promise<boolean>;
  releaseClaim: (documentId: string, at: string) => Promise<void>;
  createCompany: (company: NewCompany) => Promise<string>;
  removeCompany: (companyId: string) => Promise<void>;
  // Filtered on the document still having no company.
  linkDocument: (documentId: string, companyId: string) => Promise<boolean>;
  // Each field is written only while it is still empty, or older for the year end; true when all landed.
  updateCompany: (companyId: string, patch: CompanyPatch) => Promise<boolean>;
  // The review seal key; undefined means no value counts as decided (#750).
  sealKey: string | undefined;
};

type CommonRefusal = 'no_member' | 'bad_request' | 'not_found' | 'not_company_document' | 'too_many';

export type CompanyMatchesResponse =
  | {
      ok: true;
      linkedCompanyId: string | null;
      name: string | null;
      hasBusinessNumber: boolean;
      taxYearEnd: string | null;
      matches: CompanyMatch[];
      moreCount: number;
      complete: boolean;
      conflicting: DecidedCompany['conflicting'];
      unreadable: DecidedCompany['unreadable'];
    }
  | { ok: false; code: CommonRefusal };

export const CONFIRM_NOTES = {
  BUSINESS_NUMBER_DIFFERS: 'business_number_differs',
  BUSINESS_NUMBER_ON_OTHER_COMPANY: 'business_number_on_other_company',
  COMPANY_NOT_UPDATED: 'company_not_updated',
} as const;

export type ConfirmNote = (typeof CONFIRM_NOTES)[keyof typeof CONFIRM_NOTES];

export type ConfirmCompanyResponse =
  | { ok: true; companyId: string; created: boolean; notes: ConfirmNote[] }
  | {
      ok: false;
      code:
        | CommonRefusal
        | 'not_allowed'
        | 'still_reading'
        | 'already_linked'
        | 'values_conflict'
        | 'no_name'
        | 'company_not_found'
        | 'business_number_on_file'
        | 'too_many_companies'
        | 'already_confirmed'
        | 'link_unknown'
        | 'write_failed';
    };

const STILL_READING = 'PROCESSING';

type ConfirmRequest = { documentId: string } & ({ kind: 'create' } | { kind: 'link'; companyId: string });

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const isId = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);

const parseDocumentId = (body: unknown): string | undefined => {
  const { documentId } = asRecord(body);
  return isId(documentId) ? documentId : undefined;
};

const parseConfirmRequest = (body: unknown): ConfirmRequest | undefined => {
  const documentId = parseDocumentId(body);
  const { create, link } = asRecord(body);
  if (documentId === undefined) return undefined;
  if (create === true && link === undefined) return { documentId, kind: 'create' };
  if (create === undefined && isId(link)) return { documentId, kind: 'link', companyId: link };
  return undefined;
};

// Codes and counts only: never a name, a business number or its root (R149).
const refused = <TCode extends string>(route: string, code: TCode): { ok: false; code: TCode } => {
  console.warn(`${route}_refused ${code}`);
  return { ok: false, code };
};

// A GraphQL error can quote its input, name and number included, so only its kind is logged.
const attempted = async <TResult>(route: string, write: () => Promise<TResult>): Promise<TResult | undefined> => {
  try {
    return await write();
  } catch (error) {
    console.warn(`${route}_write_failed ${error instanceof Error ? error.name : 'unknown'}`);
    return undefined;
  }
};

const readCompanyDocument = async (
  route: string,
  documentId: string,
  dependencies: CompanyRequestDependencies,
): Promise<{ ok: true; document: CompanyDocument; decided: DecidedCompany } | { ok: false; code: CommonRefusal }> => {
  const document = await dependencies.loadDocumentAsCaller(documentId);
  if (document === undefined) return refused(route, 'not_found');
  if (!isCompanyFamily(document.documentFamily)) return refused(route, 'not_company_document');
  const facts = await dependencies.listCompanyFactsAsCaller(documentId);
  if (facts === undefined) return refused(route, 'not_found');
  if (!facts.complete) return refused(route, 'too_many');
  return { ok: true, document, decided: decidedCompany(document.documentFamily, facts.facts, dependencies.sealKey) };
};

const MATCHES_ROUTE = 'company_matches';

// Read-only: it lists, it never writes and never picks (R148).
export const handleCompanyMatchesRequest = async ({
  body,
  actorId,
  dependencies,
}: {
  body: unknown;
  actorId: string | null;
  dependencies: CompanyRequestDependencies;
}): Promise<CompanyMatchesResponse> => {
  if (actorId === null || actorId === '') return refused(MATCHES_ROUTE, 'no_member');
  const documentId = parseDocumentId(body);
  if (documentId === undefined) return refused(MATCHES_ROUTE, 'bad_request');
  const read = await readCompanyDocument(MATCHES_ROUTE, documentId, dependencies);
  if (!read.ok) return read;
  const { document, decided } = read;

  const { companies, complete } = await dependencies.listCompaniesAsCaller();
  const { shown, moreCount } = findCompanyMatches(decided, companies);
  console.log(`${MATCHES_ROUTE} shown=${shown.length} more=${moreCount} complete=${complete}`);
  return {
    ok: true,
    linkedCompanyId: document.companyId,
    name: decided.name ?? null,
    hasBusinessNumber: decided.businessNumber !== undefined,
    taxYearEnd: decided.taxYearEnd ?? null,
    matches: shown,
    moreCount,
    complete,
    conflicting: decided.conflicting,
    unreadable: decided.unreadable,
  };
};

const CONFIRM_ROUTE = 'confirm_company';

const isNewer = (candidate: string, current: string | null): boolean => current === null || candidate > current.slice(0, 10);

export type CompanyFillDependencies = Pick<CompanyRequestDependencies, 'listCompaniesAsApplication' | 'updateCompany'>;

// Fill only what the company lacks; its number is never overwritten (R153), its year end only moves forward (R152).
// The advisor's link and the automatic step (#994) both fill through here.
export const fillCompany = async (
  company: CompanyRecord,
  decided: Pick<DecidedCompany, 'businessNumber' | 'taxYearEnd'>,
  dependencies: CompanyFillDependencies,
): Promise<{ notes: ConfirmNote[]; filled: number }> => {
  const notes: ConfirmNote[] = [];
  const patch: CompanyPatch = {};
  const decidedRoot = businessNumberRoot(decided.businessNumber);
  const companyRoot = businessNumberRoot(company.businessNumber);
  const companyHasNumber = (company.businessNumber ?? '').trim() !== '';

  if (decided.businessNumber !== undefined && decidedRoot !== undefined) {
    if (companyHasNumber) {
      if (companyRoot !== decidedRoot) notes.push(CONFIRM_NOTES.BUSINESS_NUMBER_DIFFERS);
    } else {
      const everyone = await dependencies.listCompaniesAsApplication();
      const heldElsewhere =
        !everyone.complete ||
        everyone.companies.some((other) => other.id !== company.id && businessNumberRoot(other.businessNumber) === decidedRoot);
      if (heldElsewhere) notes.push(CONFIRM_NOTES.BUSINESS_NUMBER_ON_OTHER_COMPANY);
      else patch.businessNumber = decided.businessNumber;
    }
  }
  if (decided.taxYearEnd !== undefined && isNewer(decided.taxYearEnd, company.taxYearEnd)) {
    patch.taxYearEnd = decided.taxYearEnd;
  }

  if (Object.keys(patch).length > 0) {
    const updated = await attempted(CONFIRM_ROUTE, () => dependencies.updateCompany(company.id, patch));
    if (updated !== true) notes.push(CONFIRM_NOTES.COMPANY_NOT_UPDATED);
  }
  return { notes, filled: Object.keys(patch).length };
};

export const handleConfirmCompanyRequest = async ({
  body,
  actorId,
  now,
  dependencies,
}: {
  body: unknown;
  actorId: string | null;
  now: Date;
  dependencies: CompanyRequestDependencies;
}): Promise<ConfirmCompanyResponse> => {
  if (actorId === null || actorId === '') return refused(CONFIRM_ROUTE, 'no_member');
  const request = parseConfirmRequest(body);
  if (request === undefined) return refused(CONFIRM_ROUTE, 'bad_request');
  if (!(await dependencies.callerMayConfirm(request.kind))) return refused(CONFIRM_ROUTE, 'not_allowed');

  const read = await readCompanyDocument(CONFIRM_ROUTE, request.documentId, dependencies);
  if (!read.ok) return read;
  const { document, decided } = read;
  if (document.status === STILL_READING) return refused(CONFIRM_ROUTE, 'still_reading');
  if ((document.companyId ?? '') !== '') return refused(CONFIRM_ROUTE, 'already_linked');
  if (decided.conflicting.length > 0) return refused(CONFIRM_ROUTE, 'values_conflict');

  let linkTo: CompanyRecord | undefined;
  if (request.kind === 'link') {
    linkTo = await dependencies.loadCompanyAsCaller(request.companyId);
    if (linkTo === undefined) return refused(CONFIRM_ROUTE, 'company_not_found');
  } else {
    if (decided.name === undefined) return refused(CONFIRM_ROUTE, 'no_name');
    const decidedRoot = businessNumberRoot(decided.businessNumber);
    if (decidedRoot !== undefined) {
      const everyone = await dependencies.listCompaniesAsApplication();
      if (!everyone.complete) return refused(CONFIRM_ROUTE, 'too_many_companies');
      if (everyone.companies.some((company) => businessNumberRoot(company.businessNumber) === decidedRoot)) {
        return refused(CONFIRM_ROUTE, 'business_number_on_file');
      }
    }
  }

  const at = now.toISOString();
  if (!(await dependencies.claimDocument(document.id, actorId, at))) return refused(CONFIRM_ROUTE, 'already_confirmed');
  const letGo = async (code: Extract<ConfirmCompanyResponse, { ok: false }>['code']) => {
    await attempted(CONFIRM_ROUTE, () => dependencies.releaseClaim(document.id, at));
    return refused(CONFIRM_ROUTE, code);
  };

  if (linkTo !== undefined) {
    const target = linkTo;
    const linked = await attempted(CONFIRM_ROUTE, () => dependencies.linkDocument(document.id, target.id));
    if (linked === undefined) return letGo('write_failed');
    if (!linked) return letGo('already_linked');
    const { notes } = await fillCompany(target, decided, dependencies);
    console.log(`${CONFIRM_ROUTE} linked notes=${notes.join(',') || 'none'}`);
    return { ok: true, companyId: target.id, created: false, notes };
  }

  const companyId = await attempted(CONFIRM_ROUTE, () =>
    dependencies.createCompany({
      name: decided.name ?? '',
      businessNumber: decided.businessNumber ?? null,
      taxYearEnd: decided.taxYearEnd ?? null,
    }),
  );
  if (companyId === undefined) return letGo('write_failed');
  const linked = await attempted(CONFIRM_ROUTE, () => dependencies.linkDocument(document.id, companyId));
  if (linked === false) {
    // A definite "no row": someone set the Company field by hand meanwhile, so the new company is nobody's.
    await attempted(CONFIRM_ROUTE, () => dependencies.removeCompany(companyId));
    return letGo('already_linked');
  }
  // A lost reply may follow a link that landed. An extra company can be cleaned up; a removed one in use can't.
  if (linked === undefined) return letGo('link_unknown');
  console.log(`${CONFIRM_ROUTE} created notes=none`);
  return { ok: true, companyId, created: true, notes: [] };
};
