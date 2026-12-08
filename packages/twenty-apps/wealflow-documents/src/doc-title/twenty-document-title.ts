import { asRecord, type Client, nodesOf, textOrNull } from '../company/twenty-company-dependencies.ts';
import { readReviewSealKey } from '../review/review-seal.ts';
import { type DocumentTitleDependencies, type YearFact, YEAR_FIELD_NAMES } from './document-title.ts';

const PAGE_SIZE = 100;
// A document has a handful of year answers. Past this many the read stops and the title gives no
// year, so a year is never decided from part of the answers.
export const MAX_YEAR_FACTS = 500;

const yearOrNull = (value: unknown): number | null => (typeof value === 'number' && Number.isInteger(value) ? value : null);

// Requests are cast through `never`: the generated client predates the title and year fields.
export const documentTitleDependenciesWith = (client: Client): DocumentTitleDependencies => ({
  loadDocument: async (documentId) => {
    const answer = await client.query({
      extractedDocuments: {
        __args: { filter: { id: { eq: documentId } }, first: 1 },
        edges: { node: { id: true, status: true, documentFamily: true, classifierLabel: true, familyReason: true, title: true, year: true } },
      },
    } as never);
    const [node] = nodesOf(answer, 'extractedDocuments');
    if (node === undefined || typeof node.id !== 'string') return undefined;
    return {
      id: node.id,
      status: textOrNull(node.status),
      documentFamily: textOrNull(node.documentFamily),
      classifierLabel: textOrNull(node.classifierLabel),
      familyReason: textOrNull(node.familyReason),
      title: textOrNull(node.title),
      year: yearOrNull(node.year),
    };
  },
  loadYearFacts: async (documentId) => {
    const facts: YearFact[] = [];
    let after: string | undefined;
    const cursorsSeen = new Set<string>();
    for (;;) {
      const answer = await client.query({
        extractedFacts: {
          __args: {
            filter: { extractedDocumentId: { eq: documentId }, fieldName: { in: [...YEAR_FIELD_NAMES] } },
            orderBy: [{ id: 'AscNullsLast' }],
            first: PAGE_SIZE,
            ...(after !== undefined ? { after } : {}),
          },
          pageInfo: { hasNextPage: true, endCursor: true },
          edges: {
            node: {
              id: true,
              fieldName: true,
              status: true,
              editedValue: true,
              extractedValue: true,
              reviewedAt: true,
              reviewedById: true,
              rejectReason: true,
              reviewRound: true,
              reviewSeal: true,
            },
          },
        },
      } as never);
      const nodes = nodesOf(answer, 'extractedFacts');
      for (const node of nodes) {
        facts.push({
          id: typeof node.id === 'string' ? node.id : undefined,
          fieldName: textOrNull(node.fieldName),
          status: textOrNull(node.status),
          editedValue: typeof node.editedValue === 'string' ? node.editedValue : null,
          extractedValue: typeof node.extractedValue === 'string' ? node.extractedValue : null,
          reviewedAt: textOrNull(node.reviewedAt),
          reviewedById: textOrNull(node.reviewedById),
          rejectReason: textOrNull(node.rejectReason),
          reviewRound: typeof node.reviewRound === 'number' ? node.reviewRound : null,
          reviewSeal: textOrNull(node.reviewSeal),
        });
      }
      if (facts.length > MAX_YEAR_FACTS) return { facts, complete: false };
      const pageInfo = asRecord(asRecord(asRecord(answer).extractedFacts).pageInfo);
      if (pageInfo.hasNextPage === false) return { facts, complete: true };
      // no word on more pages, or more pages and no cursor to reach them: a partial read
      if (pageInfo.hasNextPage !== true || typeof pageInfo.endCursor !== 'string' || pageInfo.endCursor === '') return { facts, complete: false };
      // more pages promised but an empty page or a cursor seen before: it would never end
      if (nodes.length === 0 || cursorsSeen.has(pageInfo.endCursor)) return { facts, complete: false };
      cursorsSeen.add(pageInfo.endCursor);
      after = pageInfo.endCursor;
    }
  },
  writeTitle: async (documentId, { title, year }) => {
    const data: Record<string, unknown> = { title, year };
    await client.mutation({ updateExtractedDocument: { __args: { id: documentId, data }, id: true } } as never);
  },
  readSealKey: () => readReviewSealKey(process.env),
});
