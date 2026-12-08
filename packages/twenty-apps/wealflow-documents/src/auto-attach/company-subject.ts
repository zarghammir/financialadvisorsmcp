import { normalizeBusinessNumber } from '../company/business-number.ts';
import { compareOrgNames, foldName, ORG_NAME_RESULTS, ORG_SUFFIXES, orgName } from '../company/company-name.ts';
import { type CompanyRecord, fillCompany } from '../company/handle-company-request.ts';
import { businessNumberRoot } from '../company/match-company.ts';
import { asRecord, type Client, companyDependenciesWith } from '../company/twenty-company-dependencies.ts';
import { normalizeStoredDate } from '../person-from-documents/approved-person-values.ts';
import { type NameMatch, type SubjectAdapter, type SureValues } from './attach-engine.ts';
import { linkDocumentWith } from './twenty-attach.ts';

// #994: a T2 or a company's statements onto its company. The identity is the business number's
// nine-digit root (one company, many program accounts). With none printed, statements go by name
// alone onto an existing company only (#1051, the settings line).

// The words of a name, with only whole legal-form words dropped from its end.
const nameWords = (name: string): string => {
  let words = foldName(name);
  while (words.length > 1 && ORG_SUFFIXES.has(words[words.length - 1])) words = words.slice(0, -1);
  return words.join(' ');
};

// "same" only word for word past whole legal-form words: on the name path that is the identity, so a
// match that needs a glued legal form cut or spaces joined ("Starcorp" and "Star Inc") is only
// "similar" (CR-1, #1057). The number path counts both alike. A stored name with no letters is "empty".
export const companyNameMatch = (read: string, stored: string): NameMatch => {
  if (orgName(stored) === '') return 'empty';
  const compared = compareOrgNames(read, stored);
  if (compared === ORG_NAME_RESULTS.FULL && nameWords(read) === nameWords(stored)) return 'same';
  return compared === ORG_NAME_RESULTS.FULL || compared === ORG_NAME_RESULTS.FUZZY ? 'similar' : 'differs';
};

const wellFormed = (value: string): string | undefined => {
  const normalized = normalizeBusinessNumber(value);
  return normalized.ok && normalized.value !== null ? normalized.value : undefined;
};

// Unsure or unreadable values are left out: a fill never writes one.
const sureFill = (sure: SureValues) => {
  const businessNumber = sure.values.get('businessNumber');
  const taxYearEnd = sure.values.get('taxYearEnd');
  return {
    businessNumber: businessNumber === undefined ? undefined : wellFormed(businessNumber),
    taxYearEnd: taxYearEnd === undefined ? undefined : normalizeStoredDate(taxYearEnd),
  };
};

export const companySubject = (application: Client): SubjectAdapter<CompanyRecord> => {
  const link = linkDocumentWith(application);
  // the advisor's own writes, as the application: every company counts when checking a number is free
  const shared = companyDependenciesWith(application, application, async () => false, undefined);
  return {
    identityField: null,
    // Strict on purpose: "Ltd" against "Inc", or two program accounts of one root, are read two ways and wait.
    compareAs: (role, value) =>
      role === 'name' ? foldName(value).join(' ') : role === 'businessNumber' ? (wellFormed(value) ?? `unreadable ${value}`) : (normalizeStoredDate(value) ?? value),
    readName: (sure) => {
      const name = sure.values.get('name')?.trim();
      return name === undefined || orgName(name) === '' ? { ok: false, code: 'no_name' } : { ok: true, name };
    },
    identityOf: (sure) => {
      if (sure.unsure.has('businessNumber')) return { ok: false, reason: 'business_number_unsure' };
      const read = sure.values.get('businessNumber');
      if (read === undefined) return { ok: false, reason: 'no_business_number', notPrinted: true };
      const root = businessNumberRoot(read);
      // no space: a root is the same thing however it was read
      return root === undefined ? { ok: false, reason: 'business_number_unreadable' } : { ok: true, key: root };
    },
    listCandidates: async () => {
      const list = await shared.listCompaniesAsApplication();
      return { records: list.companies, complete: list.complete };
    },
    recordId: (company) => company.id,
    candidateKey: (company) => {
      const root = businessNumberRoot(company.businessNumber);
      return root === undefined ? null : { key: root };
    },
    candidateName: (company) => company.name ?? '',
    nameMatch: companyNameMatch,
    create: async (sure, fixedId, identity) => {
      const name = sure.values.get('name')?.trim();
      const { businessNumber, taxYearEnd } = sureFill(sure);
      if (name === undefined || businessNumber === undefined || businessNumberRoot(businessNumber) !== identity.key) throw new Error('company_not_sure');
      const data = { id: fixedId, name, businessNumber, ...(taxYearEnd !== undefined ? { taxYearEnd } : {}) };
      const answer = await application.mutation({ createCompany: { __args: { data }, id: true } } as never);
      const createdId = asRecord(asRecord(answer).createCompany).id;
      if (typeof createdId !== 'string') throw new Error('company_not_created');
      return createdId;
    },
    link: (documentId, companyId, setBy) => link(documentId, 'companyId', companyId, setBy),
    // Never renames the company and never replaces its number; the year end only moves forward.
    fill: async (company, sure) => {
      const { notes, filled } = await fillCompany(company, sureFill(sure), shared);
      return { filled, complete: !notes.includes('company_not_updated') };
    },
  };
};
