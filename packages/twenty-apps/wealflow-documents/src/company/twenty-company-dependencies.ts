import { CLIENT_SET_BY } from '../auto-attach/attach-settings.ts';
import { FACT_SUBJECTS } from '../fact-owner/fact-subject.ts';
import { readAllPages } from '../paging/read-pages.ts';
import { type AttachCompanyFactsDependencies, type AttachFact } from './attach-company-facts.ts';
import { type CompanyList, type CompanyRecord, type CompanyRequestDependencies } from './handle-company-request.ts';
import { type ConfirmKind } from './role-may-confirm-company.ts';
import { COMPANY_IDENTITY_FIELD_NAMES, type CompanySourceFact } from './t2-company-values.ts';

export type Client = { query: (request: never) => Promise<unknown>; mutation: (request: never) => Promise<unknown> };

// Twenty returns at most 200 rows a page whatever `first` asks (#783).
const FACTS_PAGE_SIZE = 200;
const MAX_FACTS_PAGES = 5;
const COMPANIES_PAGE_SIZE = 200;
export const MAX_COMPANIES = 5000;

export const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
export const textOrNull = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null);
export const nodesOf = (answer: unknown, key: string): Record<string, unknown>[] => {
  const edges = asRecord(asRecord(answer)[key]).edges;
  return Array.isArray(edges) ? edges.map((edge) => asRecord(asRecord(edge).node)) : [];
};
export const updatedRows = (answer: unknown, key: string): number => {
  const rows = asRecord(answer)[key];
  return Array.isArray(rows) ? rows.length : 0;
};

// A read the caller isn't allowed is answered like a missing record. Only the kind of error is logged.
const asCaller = async <TResult>(read: () => Promise<TResult>): Promise<TResult | undefined> => {
  try {
    return await read();
  } catch (error) {
    console.warn(`company_read_refused ${error instanceof Error ? error.name : 'unknown'}`);
    return undefined;
  }
};

const toCompany = (node: Record<string, unknown>): CompanyRecord | undefined =>
  typeof node.id === 'string'
    ? {
        id: node.id,
        name: textOrNull(node.name),
        businessNumber: textOrNull(node.businessNumber),
        taxYearEnd: textOrNull(node.taxYearEnd),
      }
    : undefined;

const COMPANY_FIELDS = { id: true, name: true, businessNumber: true, taxYearEnd: true } as const;

// Every company the client can see, page by page; complete is false past MAX_COMPANIES.
export const listCompanies = async (client: Client): Promise<CompanyList> => {
  const companies: CompanyRecord[] = [];
  let after: string | undefined;
  while (companies.length < MAX_COMPANIES) {
    const answer = await client.query({
      companies: {
        __args: { first: COMPANIES_PAGE_SIZE, orderBy: [{ id: 'AscNullsLast' }], ...(after !== undefined ? { after } : {}) },
        pageInfo: { hasNextPage: true, endCursor: true },
        edges: { node: COMPANY_FIELDS },
      },
    } as never);
    companies.push(...nodesOf(answer, 'companies').map(toCompany).filter((company): company is CompanyRecord => company !== undefined));
    const pageInfo = asRecord(asRecord(asRecord(answer).companies).pageInfo);
    if (pageInfo.hasNextPage !== true || typeof pageInfo.endCursor !== 'string') return { companies, complete: true };
    after = pageInfo.endCursor;
  }
  console.warn(`company_list_capped at=${MAX_COMPANIES}`);
  return { companies, complete: false };
};

// What the seal check and the value readers need of a fact; the person step reads the same (#531).
export const SOURCE_FACT_FIELDS = {
  id: true,
  fieldName: true,
  extractedValue: true,
  editedValue: true,
  status: true,
  holdReason: true,
  reviewedById: true,
  reviewedAt: true,
  rejectReason: true,
  reviewRound: true,
  reviewSeal: true,
  subject: true,
} as const;

export const toSourceFact = (node: Record<string, unknown>): CompanySourceFact | undefined =>
  typeof node.id === 'string' && typeof node.fieldName === 'string' && typeof node.status === 'string'
    ? {
        id: node.id,
        fieldName: node.fieldName,
        extractedValue: typeof node.extractedValue === 'string' ? node.extractedValue : null,
        editedValue: typeof node.editedValue === 'string' ? node.editedValue : null,
        status: node.status,
        holdReason: textOrNull(node.holdReason),
        reviewedById: textOrNull(node.reviewedById),
        reviewedAt: textOrNull(node.reviewedAt),
        rejectReason: textOrNull(node.rejectReason),
        reviewRound: typeof node.reviewRound === 'number' ? node.reviewRound : null,
        reviewSeal: textOrNull(node.reviewSeal),
        subject: textOrNull(node.subject),
      }
    : undefined;

const UNCONFIRMED = { companyConfirmedAt: { is: 'NULL' } };
// The fill re-checks on write what it read, so a value typed in meanwhile is never overwritten.
const STILL_NO_NUMBER = { or: [{ businessNumber: { is: 'NULL' } }, { businessNumber: { eq: '' } }] };
const yearEndBefore = (taxYearEnd: string) => ({ or: [{ taxYearEnd: { is: 'NULL' } }, { taxYearEnd: { lt: taxYearEnd } }] });
const NO_COMPANY = { companyId: { is: 'NULL' } };

// The clients are passed in so the filters can be tested; company-routes.ts makes the real ones.
export const companyDependenciesWith = (
  caller: Client,
  application: Client,
  mayConfirm: (kind: ConfirmKind) => Promise<boolean>,
  sealKey: string | undefined,
): CompanyRequestDependencies => {
  return {
    callerMayConfirm: mayConfirm,
    sealKey,

    loadDocumentAsCaller: async (documentId) => {
      const answer = await asCaller(() =>
        caller.query({
          extractedDocuments: {
            __args: { filter: { id: { eq: documentId } }, first: 1 },
            edges: { node: { id: true, documentFamily: true, status: true, companyId: true } },
          },
        } as never),
      );
      const [node] = nodesOf(answer, 'extractedDocuments');
      if (node?.id !== documentId) return undefined;
      return {
        id: documentId,
        documentFamily: textOrNull(node.documentFamily),
        status: textOrNull(node.status),
        companyId: textOrNull(node.companyId),
      };
    },

    // Page by page (Twenty gives at most 200 rows a page); complete is false past MAX_FACTS_PAGES (#783).
    listCompanyFactsAsCaller: async (documentId) => {
      const read = await readAllPages(async (after) => {
        const answer = await asCaller(() =>
          caller.query({
            extractedFacts: {
              __args: {
                filter: {
                  and: [
                    { extractedDocumentId: { eq: documentId } },
                    { fieldName: { in: [...COMPANY_IDENTITY_FIELD_NAMES] } },
                  ],
                },
                orderBy: [{ id: 'AscNullsLast' }],
                first: FACTS_PAGE_SIZE,
                ...(after !== undefined ? { after } : {}),
              },
              pageInfo: { hasNextPage: true, endCursor: true },
              edges: { node: SOURCE_FACT_FIELDS },
            },
          } as never),
        );
        if (answer === undefined) return undefined;
        const pageInfo = asRecord(asRecord(asRecord(answer).extractedFacts).pageInfo);
        return { nodes: nodesOf(answer, 'extractedFacts'), hasNextPage: pageInfo.hasNextPage, endCursor: pageInfo.endCursor };
      }, MAX_FACTS_PAGES);
      if (read === undefined) return undefined;
      if (!read.complete) console.warn(`company_facts_capped at=${MAX_FACTS_PAGES * FACTS_PAGE_SIZE}`);
      return {
        facts: read.nodes.map(toSourceFact).filter((fact): fact is CompanySourceFact => fact !== undefined),
        complete: read.complete,
      };
    },

    listCompaniesAsCaller: async () => (await asCaller(() => listCompanies(caller))) ?? { companies: [], complete: false },

    loadCompanyAsCaller: async (companyId) => {
      const answer = await asCaller(() =>
        caller.query({
          companies: { __args: { filter: { id: { eq: companyId } }, first: 1 }, edges: { node: COMPANY_FIELDS } },
        } as never),
      );
      const [company] = nodesOf(answer, 'companies').map(toCompany);
      return company?.id === companyId ? company : undefined;
    },

    listCompaniesAsApplication: () => listCompanies(application),

    claimDocument: async (documentId, actorId, at) =>
      updatedRows(
        await application.mutation({
          updateExtractedDocuments: {
            __args: {
              filter: { and: [{ id: { eq: documentId } }, NO_COMPANY, UNCONFIRMED] },
              data: { companyConfirmedAt: at, companyConfirmedById: actorId },
            },
            id: true,
          },
        } as never),
        'updateExtractedDocuments',
      ) === 1,

    releaseClaim: async (documentId, at) => {
      await application.mutation({
        updateExtractedDocuments: {
          __args: {
            filter: { and: [{ id: { eq: documentId } }, NO_COMPANY, { companyConfirmedAt: { eq: at } }] },
            data: { companyConfirmedAt: null, companyConfirmedById: null },
          },
          id: true,
        },
      } as never);
    },

    createCompany: async (company) => {
      const answer = await application.mutation({ createCompany: { __args: { data: company }, id: true } } as never);
      const companyId = asRecord(asRecord(answer).createCompany).id;
      if (typeof companyId !== 'string') throw new Error('company_not_created');
      return companyId;
    },

    removeCompany: async (companyId) => {
      await application.mutation({ deleteCompany: { __args: { id: companyId }, id: true } } as never);
    },

    linkDocument: async (documentId, companyId) =>
      updatedRows(
        await application.mutation({
          updateExtractedDocuments: {
            __args: { filter: { and: [{ id: { eq: documentId } }, NO_COMPANY] }, data: { companyId, clientSetBy: CLIENT_SET_BY.ADVISOR } },
            id: true,
          },
        } as never),
        'updateExtractedDocuments',
      ) === 1,

    updateCompany: async (companyId, patch) => {
      const writes = [
        ...(patch.businessNumber !== undefined
          ? [{ when: STILL_NO_NUMBER, data: { businessNumber: patch.businessNumber } }]
          : []),
        ...(patch.taxYearEnd !== undefined
          ? [{ when: yearEndBefore(patch.taxYearEnd), data: { taxYearEnd: patch.taxYearEnd } }]
          : []),
      ];
      let landed = 0;
      for (const { when, data } of writes) {
        const answer = await application.mutation({
          updateCompanies: { __args: { filter: { and: [{ id: { eq: companyId } }, when] }, data }, id: true },
        } as never);
        landed += updatedRows(answer, 'updateCompanies');
      }
      return landed === writes.length;
    },
  };
};

const toAttachFact = (node: Record<string, unknown>): AttachFact | undefined =>
  typeof node.id === 'string'
    ? {
        id: node.id,
        subject: textOrNull(node.subject),
        partyIndex: typeof node.partyIndex === 'number' ? node.partyIndex : null,
        personId: textOrNull(node.personId),
        companyId: textOrNull(node.companyId),
      }
    : undefined;

const OWNERLESS = [{ personId: { is: 'NULL' } }, NO_COMPANY];

export const attachDependenciesWith = (application: Client): AttachCompanyFactsDependencies => {
  return {
    readDocumentCompanyId: async (documentId) => {
      const [node] = nodesOf(
        await application.query({
          extractedDocuments: {
            __args: { filter: { id: { eq: documentId } }, first: 1 },
            edges: { node: { id: true, companyId: true } },
          },
        } as never),
        'extractedDocuments',
      );
      return node?.id === documentId ? textOrNull(node.companyId) : undefined;
    },

    listOwnerlessFacts: async (documentId, first) =>
      nodesOf(
        await application.query({
          extractedFacts: {
            __args: {
              filter: {
                and: [{ extractedDocumentId: { eq: documentId } }, { subject: { in: [FACT_SUBJECTS.COMPANY, FACT_SUBJECTS.PARTY] } }, ...OWNERLESS],
              },
              orderBy: [{ id: 'AscNullsLast' }],
              first,
            },
            edges: { node: { id: true, subject: true, partyIndex: true, personId: true, companyId: true } },
          },
        } as never),
        'extractedFacts',
      )
        .map(toAttachFact)
        .filter((fact): fact is AttachFact => fact !== undefined),

    setFactCompany: async (factId, companyId) =>
      updatedRows(
        await application.mutation({
          updateExtractedFacts: {
            __args: { filter: { and: [{ id: { eq: factId } }, ...OWNERLESS] }, data: { companyId } },
            id: true,
          },
        } as never),
        'updateExtractedFacts',
      ) === 1,
  };
};
