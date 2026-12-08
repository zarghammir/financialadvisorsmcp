import { type AttachCompanyFactsDependencies, type AttachFact } from '../attach-company-facts.ts';
import { type CompanyRecord, type CompanyRequestDependencies, type CompanyDocument } from '../handle-company-request.ts';
import { TEST_SEAL_KEY, withReviewSeal } from '../../review/__tests__/sealed-fixture.ts';
import { type CompanySourceFact, STATEMENT_COMPANY_FIELD_NAMES, T2_COMPANY_FIELD_NAMES } from '../t2-company-values.ts';

// Synthetic only: made-up names, and business numbers that fail the check digit.
export const BUSINESS_NUMBER = '123456789';
export const OTHER_BUSINESS_NUMBER = '987654321';
export const ADVISOR = '44444444-4444-4444-8444-444444444444';
export const DOCUMENT_ID = '33333333-3333-4333-8333-333333333333';
export const NOW = new Date('2026-11-11T18:00:00.000Z');
export const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export type FakeFact = CompanySourceFact & AttachFact & { extractedDocumentId: string };

const approved = (n: number, fieldName: string, value: string, subject = 'COMPANY'): FakeFact =>
  withReviewSeal(unsealed(n, fieldName, value, subject));

const unsealed = (n: number, fieldName: string, value: string, subject: string): FakeFact => ({
  id: id(100 + n),
  extractedDocumentId: DOCUMENT_ID,
  fieldName,
  extractedValue: value,
  editedValue: null,
  status: 'APPROVED',
  holdReason: null,
  // The review route's stamp and seal: an approved value counts only with both.
  reviewedById: ADVISOR,
  reviewedAt: NOW.toISOString(),
  subject,
  partyIndex: null,
  personId: null,
  companyId: null,
});

// A T2's identity facts, an amount, and a shareholder row: all owner-less until a company is picked.
export const t2Facts = ({
  name,
  businessNumber,
  taxYearEnd,
}: { name?: string; businessNumber?: string; taxYearEnd?: string }): FakeFact[] => [
  ...(name !== undefined ? [approved(1, T2_COMPANY_FIELD_NAMES.NAME, name)] : []),
  ...(businessNumber !== undefined ? [approved(2, T2_COMPANY_FIELD_NAMES.BUSINESS_NUMBER, businessNumber)] : []),
  ...(taxYearEnd !== undefined ? [approved(3, T2_COMPANY_FIELD_NAMES.TAX_YEAR_END, taxYearEnd)] : []),
  approved(4, 't2.net_income', '125000'),
  { ...approved(5, 't2.parties.share_pct', '100', 'PARTY'), partyIndex: 1 },
];

// A company's financial statements (#986): the cover's name, a number when printed, the year end, an amount.
export const statementFacts = ({
  name,
  businessNumber,
  yearEnd,
}: { name?: string; businessNumber?: string; yearEnd?: string }): FakeFact[] => [
  ...(name !== undefined ? [approved(1, STATEMENT_COMPANY_FIELD_NAMES.NAME, name)] : []),
  ...(businessNumber !== undefined ? [approved(2, STATEMENT_COMPANY_FIELD_NAMES.BUSINESS_NUMBER, businessNumber)] : []),
  ...(yearEnd !== undefined ? [approved(3, STATEMENT_COMPANY_FIELD_NAMES.TAX_YEAR_END, yearEnd)] : []),
  approved(4, 'financial_statements.total_assets', '480000'),
];

export const t2Document = (overrides: Partial<CompanyDocument> = {}): CompanyDocument => ({
  id: DOCUMENT_ID,
  documentFamily: 'T2',
  status: 'READY',
  companyId: null,
  ...overrides,
});

export type FakeCall = { kind: string; arguments: unknown[] };

export const fakeWorkspace = ({
  document = t2Document(),
  facts = [],
  companies = [],
  mayConfirm = true,
  companiesComplete = true,
  failCreate = false,
  failUpdate = false,
  linkThrowsAfterCommit = false,
}: {
  document?: CompanyDocument;
  facts?: FakeFact[];
  companies?: CompanyRecord[];
  mayConfirm?: boolean | { create: boolean; link: boolean };
  companiesComplete?: boolean;
  failCreate?: boolean;
  failUpdate?: boolean;
  linkThrowsAfterCommit?: boolean;
} = {}) => {
  const state = {
    document: { ...document },
    confirmedAt: null as string | null,
    confirmedById: null as string | null,
    facts: facts.map((fact) => ({ ...fact })),
    companies: companies.map((company) => ({ ...company })),
  };
  const calls: FakeCall[] = [];
  const record = (kind: string, ...values: unknown[]) => calls.push({ kind, arguments: values });
  const list = () => ({ companies: state.companies.map((company) => ({ ...company })), complete: companiesComplete });

  const dependencies: CompanyRequestDependencies = {
    sealKey: TEST_SEAL_KEY,
    callerMayConfirm: async (kind) => (typeof mayConfirm === 'boolean' ? mayConfirm : mayConfirm[kind]),
    loadDocumentAsCaller: async (documentId) => (documentId === state.document.id ? { ...state.document } : undefined),
    listCompanyFactsAsCaller: async (documentId) =>
      documentId === state.document.id
        ? { facts: state.facts.filter((fact) => fact.extractedDocumentId === documentId), complete: true }
        : undefined,
    listCompaniesAsCaller: async () => list(),
    loadCompanyAsCaller: async (companyId) => state.companies.find((company) => company.id === companyId),
    listCompaniesAsApplication: async () => list(),
    claimDocument: async (documentId, actorId, at) => {
      record('claimDocument', documentId, actorId, at);
      if (documentId !== state.document.id || state.document.companyId !== null || state.confirmedAt !== null) return false;
      state.confirmedAt = at;
      state.confirmedById = actorId;
      return true;
    },
    releaseClaim: async (documentId, at) => {
      record('releaseClaim', documentId, at);
      if (state.confirmedAt === at && state.document.companyId === null) {
        state.confirmedAt = null;
        state.confirmedById = null;
      }
    },
    createCompany: async (data) => {
      record('createCompany', data);
      // A GraphQL error that echoes its input.
      if (failCreate) throw new Error(`could not create ${JSON.stringify(data)}`);
      const companyId = id(900 + state.companies.length);
      state.companies.push({ id: companyId, ...data });
      return companyId;
    },
    removeCompany: async (companyId) => {
      record('removeCompany', companyId);
      state.companies = state.companies.filter((company) => company.id !== companyId);
    },
    linkDocument: async (documentId, companyId) => {
      record('linkDocument', documentId, companyId);
      if (documentId !== state.document.id || state.document.companyId !== null) return false;
      state.document.companyId = companyId;
      // The write landed; only the reply is lost.
      if (linkThrowsAfterCommit) throw new Error('socket hang up');
      return true;
    },
    updateCompany: async (companyId, patch) => {
      record('updateCompany', companyId, patch);
      if (failUpdate) throw new Error(`could not update ${JSON.stringify(patch)}`);
      // Like the real write: each field only while still empty, or older for the year end.
      const company = state.companies.find((item) => item.id === companyId);
      if (company === undefined) return false;
      let landed = true;
      if (patch.businessNumber !== undefined) {
        if ((company.businessNumber ?? '') === '') company.businessNumber = patch.businessNumber;
        else landed = false;
      }
      if (patch.taxYearEnd !== undefined) {
        if (company.taxYearEnd === null || company.taxYearEnd < patch.taxYearEnd) company.taxYearEnd = patch.taxYearEnd;
        else landed = false;
      }
      return landed;
    },
  };

  const attach: AttachCompanyFactsDependencies = {
    readDocumentCompanyId: async (documentId) => (documentId === state.document.id ? state.document.companyId : undefined),
    listOwnerlessFacts: async (documentId, first) =>
      state.facts
        .filter(
          (fact) =>
            fact.extractedDocumentId === documentId &&
            (fact.subject === 'COMPANY' || fact.subject === 'PARTY') &&
            fact.personId === null &&
            fact.companyId === null,
        )
        .slice(0, first)
        .map((fact) => ({ ...fact })),
    setFactCompany: async (factId, companyId) => {
      record('setFactCompany', factId, companyId);
      const fact = state.facts.find((item) => item.id === factId);
      if (fact === undefined || fact.personId !== null || fact.companyId !== null) return false;
      fact.companyId = companyId;
      return true;
    },
  };

  return { state, calls, dependencies, attach };
};

// Everything printed while the run went, so a test can prove no name or number was logged.
export const captureLogs = async <TResult>(run: () => Promise<TResult>): Promise<{ result: TResult; printed: string }> => {
  const lines: string[] = [];
  const methods = ['log', 'info', 'warn', 'error', 'debug'] as const;
  const originals = methods.map((method) => console[method]);
  for (const method of methods) console[method] = (...values: unknown[]) => lines.push(values.map(String).join(' '));
  try {
    const result = await run();
    return { result, printed: lines.join('\n') };
  } finally {
    methods.forEach((method, index) => {
      console[method] = originals[index];
    });
  }
};
