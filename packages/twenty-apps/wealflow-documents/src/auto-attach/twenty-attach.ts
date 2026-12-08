import {
  asRecord,
  type Client,
  nodesOf,
  SOURCE_FACT_FIELDS,
  textOrNull,
  toSourceFact,
  updatedRows,
} from '../company/twenty-company-dependencies.ts';
import { OWNER_FIELDS } from '../company/org-tree-model.ts';
import { readAllPages } from '../paging/read-pages.ts';
import { type SourceFact } from '../person-from-documents/approved-person-values.ts';
import { CLIENT_SET_BY, type ClientSetBy } from './attach-settings.ts';
import { type AttachDocument, type AttachEngineDependencies } from './attach-engine.ts';
import { type PartyFact } from './shareholder-people.ts';

// #987: the engine's reads and writes on Twenty, as the application (nobody is signed in when a
// reading finishes). The subject adapters link through linkDocumentWith, so both links share one filter.

const FACTS_PAGE_SIZE = 200;
const MAX_FACTS_PAGES = 5;
const NO_PERSON = { personId: { is: 'NULL' } };
const NO_COMPANY = { companyId: { is: 'NULL' } };

export const loadAttachDocumentWith =
  (application: Client) =>
  async (documentId: string, fields: readonly string[]): Promise<AttachDocument | undefined> => {
    const extra = Object.fromEntries(fields.map((field) => [field, true]));
    const [node] = nodesOf(
      await application.query({
        extractedDocuments: {
          __args: { filter: { id: { eq: documentId } }, first: 1 },
          edges: { node: { id: true, documentFamily: true, status: true, personId: true, companyId: true, ...extra } },
        },
      } as never),
      'extractedDocuments',
    );
    if (node?.id !== documentId) return undefined;
    return {
      id: documentId,
      documentFamily: textOrNull(node.documentFamily),
      status: textOrNull(node.status),
      personId: textOrNull(node.personId),
      companyId: textOrNull(node.companyId),
      values: Object.fromEntries(fields.map((field) => [field, textOrNull(node[field])])),
    };
  };

// Page by page; complete is false past MAX_FACTS_PAGES or on a page that says "more" with no cursor.
export const listAttachFactsWith =
  (application: Client) =>
  async (documentId: string, fieldNames: readonly string[]): Promise<{ facts: SourceFact[]; complete: boolean }> => {
    if (fieldNames.length === 0) return { facts: [], complete: true };
    const read = await readAllPages(async (after) => {
      const answer = await application.query({
        extractedFacts: {
          __args: {
            filter: { and: [{ extractedDocumentId: { eq: documentId } }, { fieldName: { in: [...fieldNames] } }] },
            orderBy: [{ id: 'AscNullsLast' }],
            first: FACTS_PAGE_SIZE,
            ...(after !== undefined ? { after } : {}),
          },
          pageInfo: { hasNextPage: true, endCursor: true },
          edges: { node: SOURCE_FACT_FIELDS },
        },
      } as never);
      const pageInfo = asRecord(asRecord(asRecord(answer).extractedFacts).pageInfo);
      return { nodes: nodesOf(answer, 'extractedFacts'), hasNextPage: pageInfo.hasNextPage, endCursor: pageInfo.endCursor };
    }, MAX_FACTS_PAGES);
    if (read === undefined) return { facts: [], complete: false };
    return { facts: read.nodes.map(toSourceFact).filter((fact): fact is NonNullable<typeof fact> => fact !== undefined), complete: read.complete };
  };

const PARTY_FACT_FIELDS = {
  ...SOURCE_FACT_FIELDS,
  partyIndex: true,
  extractedDocumentId: true,
  pageNumber: true,
  boxX: true,
  boxY: true,
  boxWidth: true,
  boxHeight: true,
} as const;

const numberOrNull = (value: unknown): number | null => (typeof value === 'number' ? value : null);

// #1152: one T2's Schedule 50 facts, by the document, with the row and box the Owners tab reads.
export const listPartyFactsWith =
  (application: Client) =>
  async (documentId: string): Promise<{ facts: PartyFact[]; complete: boolean }> => {
    const read = await readAllPages(async (after) => {
      const answer = await application.query({
        extractedFacts: {
          __args: {
            filter: { and: [{ extractedDocumentId: { eq: documentId } }, { fieldName: { in: [...OWNER_FIELDS] } }] },
            orderBy: [{ id: 'AscNullsLast' }],
            first: FACTS_PAGE_SIZE,
            ...(after !== undefined ? { after } : {}),
          },
          pageInfo: { hasNextPage: true, endCursor: true },
          edges: { node: PARTY_FACT_FIELDS },
        },
      } as never);
      const pageInfo = asRecord(asRecord(asRecord(answer).extractedFacts).pageInfo);
      return { nodes: nodesOf(answer, 'extractedFacts'), hasNextPage: pageInfo.hasNextPage, endCursor: pageInfo.endCursor };
    }, MAX_FACTS_PAGES);
    if (read === undefined) return { facts: [], complete: false };
    const facts = read.nodes.flatMap((node): PartyFact[] => {
      const fact = toSourceFact(node);
      if (fact === undefined) return [];
      return [
        {
          ...fact,
          partyIndex: numberOrNull(node.partyIndex),
          extractedDocumentId: textOrNull(node.extractedDocumentId),
          pageNumber: numberOrNull(node.pageNumber),
          boxX: numberOrNull(node.boxX),
          boxY: numberOrNull(node.boxY),
          boxWidth: numberOrNull(node.boxWidth),
          boxHeight: numberOrNull(node.boxHeight),
        },
      ];
    });
    return { facts, complete: read.complete };
  };

// #1152: a person from a shareholder's name only; nothing else is known of them
export const createNamedPersonWith =
  (application: Client) =>
  async (fixedId: string, name: { firstName: string; lastName: string }): Promise<string> => {
    const answer = await application.mutation({ createPerson: { __args: { data: { id: fixedId, name } }, id: true } } as never);
    const createdId = asRecord(asRecord(answer).createPerson).id;
    if (typeof createdId !== 'string') throw new Error('person_not_created');
    return createdId;
  };

export const linkDocumentWith =
  (application: Client) =>
  async (documentId: string, linkField: 'personId' | 'companyId', recordId: string, setBy: ClientSetBy): Promise<boolean> =>
    updatedRows(
      await application.mutation({
        updateExtractedDocuments: {
          __args: {
            filter: { and: [{ id: { eq: documentId } }, NO_PERSON, NO_COMPANY] },
            data: { [linkField]: recordId, clientSetBy: setBy },
          },
          id: true,
        },
      } as never),
      'updateExtractedDocuments',
    ) === 1;

const sameLink = (field: 'personId' | 'companyId', value: string | null) =>
  value === null ? { [field]: { is: 'NULL' } } : { [field]: { eq: value } };

export const clearClientSetByWith =
  (application: Client): AttachEngineDependencies['clearClientSetBy'] =>
  async (documentId, { personId, companyId }, setBy) =>
    updatedRows(
      await application.mutation({
        updateExtractedDocuments: {
          __args: {
            filter: {
              and: [{ id: { eq: documentId } }, sameLink('personId', personId), sameLink('companyId', companyId), { clientSetBy: { eq: setBy } }],
            },
            data: { clientSetBy: null },
          },
          id: true,
        },
      } as never),
      'updateExtractedDocuments',
    ) === 1;

// No step link: no clientSetBy, another one, or no link at all. NULL is spelled out: SQL drops it from NOT IN.
export const NOT_STEP_LINKED = {
  or: [{ clientSetBy: { is: 'NULL' } }, { not: { clientSetBy: { in: [CLIENT_SET_BY.AUTO_ATTACHED, CLIENT_SET_BY.AUTO_CREATED] } } }, { and: [NO_PERSON, NO_COMPANY] }],
};

// #1016: the last run's outcome code, on the document by id; nothing else is written
export const recordAttachOutcomeWith =
  (application: Client): AttachEngineDependencies['recordOutcome'] =>
  async (documentId, code, options) =>
    updatedRows(
      await application.mutation({
        updateExtractedDocuments: {
          __args: { filter: options?.unlessStepLinked === true ? { and: [{ id: { eq: documentId } }, NOT_STEP_LINKED] } : { id: { eq: documentId } }, data: { attachOutcome: code } },
          id: true,
        },
      } as never),
      'updateExtractedDocuments',
    ) === 1;
