import { BUSINESS_NUMBER, DOCUMENT_ID, id } from '../../company/__tests__/company-fakes.ts';
import { type Client } from '../../company/twenty-company-dependencies.ts';
import { TEST_SEAL_KEY } from '../../review/__tests__/sealed-fixture.ts';
import { autoRecordId, runAutoAttach } from '../attach-engine.ts';
import { attachEngineDependenciesWith } from '../entries.ts';
import { SETTINGS_SWITCHED_ON } from './settings-switched-on.ts';
import { outcomeTarget, unreviewed } from './twenty-fake.ts';

// Synthetic only: made-up companies, and business numbers that fail the check digit.
export const NAME = 'Maple Ridge Holdings Ltd.';
export const RC = `${BUSINESS_NUMBER}RC0001`;
export const NEW_ID = autoRecordId('COMPANY', { key: BUSINESS_NUMBER }, TEST_SEAL_KEY);

export type FakeDocument = { id: string; documentFamily: string; status: string; personId: string | null; companyId: string | null; clientSetBy: string | null };
export type FakeCompany = { id: string; name: string | null; businessNumber: string | null; taxYearEnd: string | null };

export const document = (change: Partial<FakeDocument> = {}): FakeDocument => ({
  id: DOCUMENT_ID,
  documentFamily: 'T2',
  status: 'READY',
  personId: null,
  companyId: null,
  clientSetBy: null,
  ...change,
});
export const company = (n: number, change: Partial<FakeCompany> = {}): FakeCompany => ({ id: id(n), name: NAME, businessNumber: RC, taxYearEnd: null, ...change });

export const t2 = ({ name = NAME, businessNumber = BUSINESS_NUMBER, yearEnd = '2024-12-31' }: { name?: string; businessNumber?: string; yearEnd?: string } = {}) => [
  unreviewed(1, 't2_schedule_50.legal_name', name),
  unreviewed(2, 't2_schedule_50.business_number', businessNumber),
  unreviewed(3, 't2_schedule_50.tax_year_end', yearEnd),
  unreviewed(4, 't2.net_income', '125000'),
];
export const statements = ({ businessNumber, documentId = DOCUMENT_ID, name = NAME }: { businessNumber?: string; documentId?: string; name?: string } = {}) =>
  [
    unreviewed(1, 'financial_statements.legal_name', name),
    ...(businessNumber !== undefined ? [unreviewed(2, 'financial_statements.business_number', businessNumber)] : []),
    unreviewed(3, 'financial_statements.year_end', '2025-03-31'),
  ].map((fact) => ({ ...fact, id: documentId === DOCUMENT_ID ? fact.id : `${fact.id.slice(0, -3)}9${fact.id.slice(-2)}`, extractedDocumentId: documentId }));

const record = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {});

// Twenty as the application sees it, for the company calls: a taken id or business number fails a
// create, as the unique index does, and a link is filtered like the real one.
export const fakeTwenty = ({
  documents = [document()],
  facts = t2(),
  companies = [],
  deletedIds = [],
  companiesCapped = false,
}: {
  documents?: FakeDocument[];
  facts?: ReturnType<typeof t2>;
  companies?: FakeCompany[];
  deletedIds?: string[];
  companiesCapped?: boolean;
} = {}) => {
  const state = {
    documents: new Map(documents.map((item) => [item.id, { ...item }])),
    companies: companies.map((item) => ({ ...item })),
    // the next list as it was: a second run that read it before the first wrote
    staleOnce: undefined as FakeCompany[] | undefined,
  };
  const writes: string[] = [];
  const outcomes: string[] = [];
  const edges = (nodes: unknown[]) => ({ edges: nodes.map((node) => ({ node })) });
  const query = async (request: never): Promise<unknown> => {
    const [[key, body]] = Object.entries(record(request));
    const args = record(record(body).__args);
    const and = (record(args.filter).and ?? []) as Record<string, Record<string, unknown>>[];
    if (key === 'extractedDocuments') {
      const found = state.documents.get(String(record(record(args.filter).id).eq));
      return { extractedDocuments: edges(found === undefined ? [] : [found]) };
    }
    if (key === 'extractedFacts') {
      const names = record(and[1].fieldName).in as string[];
      const nodes = facts.filter((fact) => fact.extractedDocumentId === record(and[0].extractedDocumentId).eq && names.includes(fact.fieldName));
      return { extractedFacts: { ...edges(nodes), pageInfo: { hasNextPage: false, endCursor: null } } };
    }
    if (key === 'companies') {
      // a full page each time, always with more: the list stops at its cap, never complete
      if (companiesCapped)
        return { companies: { ...edges(Array.from({ length: 200 }, (_, n) => company(1000 + n, { businessNumber: null, name: `Other ${n}` }))), pageInfo: { hasNextPage: true, endCursor: 'next' } } };
      const listed = state.staleOnce ?? state.companies;
      state.staleOnce = undefined;
      return { companies: { ...edges(listed), pageInfo: { hasNextPage: false, endCursor: null } } };
    }
    throw new Error(`unexpected query ${key}`);
  };
  const mutation = async (request: never): Promise<unknown> => {
    const [[key, body]] = Object.entries(record(request));
    const args = record(record(body).__args);
    const data = record(args.data);
    if (key === 'updateExtractedDocuments' && 'attachOutcome' in data) {
      // #1016: the outcome code, kept apart from the link writes
      const found = outcomeTarget(state.documents, args.filter);
      if (found === undefined) return { updateExtractedDocuments: [] };
      outcomes.push(data.attachOutcome === null ? 'cleared' : String(data.attachOutcome));
      return { updateExtractedDocuments: [{ id: found.id }] };
    }
    writes.push(key);
    if (key === 'createCompany') {
      // a GraphQL error that echoes its input
      const taken = deletedIds.includes(String(data.id)) || state.companies.some((item) => item.id === data.id || item.businessNumber === data.businessNumber);
      if (taken) throw new Error(`duplicate key ${JSON.stringify(data)}`);
      state.companies.push({ id: String(data.id), name: String(data.name), businessNumber: String(data.businessNumber), taxYearEnd: typeof data.taxYearEnd === 'string' ? data.taxYearEnd : null });
      return { createCompany: { id: data.id } };
    }
    if (key === 'updateExtractedDocuments') {
      const [first, ...rest] = (record(args.filter).and ?? []) as Record<string, Record<string, unknown>>[];
      const found = state.documents.get(String(record(first.id).eq));
      const empty = (field: string) => rest.some((condition) => record(condition[field]).is === 'NULL');
      if (found === undefined || (empty('personId') && found.personId !== null) || (empty('companyId') && found.companyId !== null)) return { updateExtractedDocuments: [] };
      Object.assign(found, data);
      return { updateExtractedDocuments: [{ id: found.id }] };
    }
    if (key === 'updateCompanies') {
      const [first] = (record(args.filter).and ?? []) as Record<string, Record<string, unknown>>[];
      const found = state.companies.find((item) => item.id === record(first.id).eq);
      if (found === undefined) return { updateCompanies: [] };
      if (typeof data.businessNumber === 'string' && (found.businessNumber ?? '') === '') found.businessNumber = data.businessNumber;
      else if (typeof data.taxYearEnd === 'string' && (found.taxYearEnd === null || found.taxYearEnd < data.taxYearEnd)) found.taxYearEnd = data.taxYearEnd;
      else return { updateCompanies: [] };
      return { updateCompanies: [{ id: found.id }] };
    }
    throw new Error(`unexpected mutation ${key}`);
  };
  const client: Client = { query, mutation };
  // return { state, writes, outcomes, dependencies: attachEngineDependenciesWith(client, TEST_SEAL_KEY) };
  // #1253: the engine as it runs with its families switched on; the demo's real settings have them off
  return { state, writes, outcomes, client, dependencies: attachEngineDependenciesWith(client, TEST_SEAL_KEY, SETTINGS_SWITCHED_ON) };
};

export const run = (twenty: ReturnType<typeof fakeTwenty>, documentId = DOCUMENT_ID) => runAutoAttach(documentId, twenty.dependencies);
export const linkOf = (twenty: ReturnType<typeof fakeTwenty>, documentId = DOCUMENT_ID) => {
  const found = twenty.state.documents.get(documentId);
  return { personId: found?.personId, companyId: found?.companyId, clientSetBy: found?.clientSetBy };
};
