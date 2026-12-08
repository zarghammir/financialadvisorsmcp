import { MAX_WORDS_FILE_BYTES, readPageWords, wordsFileWhole } from '../classify/twenty-classify-document.ts';
import { asRecord, type Client, nodesOf, textOrNull, updatedRows } from '../company/twenty-company-dependencies.ts';
import { parsePageWordsFile } from '../extract/document-words.ts';
import { readIntakeLimits } from '../intake/intake-limits.ts';
import { listPeople } from '../person-from-documents/twenty-person-dependencies.ts';
import { readAllPages } from '../paging/read-pages.ts';
import { pageWordsLabel } from '../pipeline/read-document.ts';
import { readStoredFile } from '../sin-gate/gate.ts';
import { type FamilyTieStatus } from './family-tie-rules.ts';
import { type TieNode, type TieRequestDependencies } from './handle-tie-request.ts';
import { type SuggestTiesDependencies } from './run-suggest-ties.ts';
import { type ExistingTie, type FactBox, type NameFact, type WordsPage } from './suggest-ties.ts';

const TIE_FIELDS = { id: true, status: true, kind: true, name: true, birthDate: true, personId: true, relativeId: true, sourceDocumentId: true, sourceFactIds: true } as const;
const STILL_SUGGESTED = { status: { eq: 'SUGGESTED' } };
const STATUSES: readonly string[] = ['SUGGESTED', 'CONFIRMED', 'UNDONE'];

const toTie = (node: Record<string, unknown>): ExistingTie | undefined =>
  typeof node.id === 'string' && STATUSES.includes(String(node.status))
    ? {
        id: node.id,
        status: node.status as FamilyTieStatus,
        kind: String(node.kind ?? ''),
        name: textOrNull(node.name),
        birthDate: textOrNull(node.birthDate),
        personId: textOrNull(node.personId),
        relativeId: textOrNull(node.relativeId),
        sourceDocumentId: textOrNull(node.sourceDocumentId),
        factIds: Array.isArray(node.sourceFactIds) ? node.sourceFactIds.filter((id): id is string => typeof id === 'string') : null,
      }
    : undefined;

const isTie = (tie: ExistingTie | undefined): tie is ExistingTie => tie !== undefined;

// A read the caller isn't allowed is answered like a missing tie. Only the kind of error is logged.
const asCaller = async <TResult>(read: () => Promise<TResult>): Promise<TResult | undefined> => {
  try {
    return await read();
  } catch (error) {
    console.warn(`tie_read_refused ${error instanceof Error ? error.name : 'unknown'}`);
    return undefined;
  }
};

export const tieRequestDependenciesWith = (caller: Client): TieRequestDependencies => ({
  readTie: async (tieId) =>
    asCaller(async () => {
      const [node] = nodesOf(await caller.query({ familyTies: { __args: { first: 1, filter: { id: { eq: tieId } } }, edges: { node: TIE_FIELDS } } } as never), 'familyTies');
      const tie = node === undefined ? undefined : toTie(node);
      return tie === undefined ? undefined : ({ id: tie.id, status: tie.status, kind: tie.kind, name: tie.name, birthDate: tie.birthDate ?? null, personId: tie.personId, relativeId: tie.relativeId } satisfies TieNode);
    }),
  createPerson: async ({ firstName, lastName, dateOfBirth }) => {
    const data = { name: { firstName, lastName }, ...(dateOfBirth === null ? {} : { dateOfBirth }) };
    const answer = await caller.mutation({ createPerson: { __args: { data }, id: true } } as never);
    const personId = asRecord(asRecord(answer).createPerson).id;
    if (typeof personId !== 'string') throw new Error('person_not_created');
    return personId;
  },
  setRelative: async (tieId, relativeId) =>
    updatedRows(
      await caller.mutation({
        updateFamilyTies: { __args: { filter: { and: [{ id: { eq: tieId } }, STILL_SUGGESTED, { relativeId: { is: 'NULL' } }] }, data: { relativeId } }, id: true },
      } as never),
      'updateFamilyTies',
    ) === 1,
  writeTie: async (tieId, update) =>
    updatedRows(
      await caller.mutation({ updateFamilyTies: { __args: { filter: { and: [{ id: { eq: tieId } }, STILL_SUGGESTED] }, data: update }, id: true } } as never),
      'updateFamilyTies',
    ) === 1,
  now: () => new Date().toISOString(),
});

const fraction = (value: unknown): value is number => typeof value === 'number' && value >= 0 && value <= 1;
const boxOf = (node: Record<string, unknown>): FactBox | null => {
  const { pageNumber, boxX, boxY, boxWidth, boxHeight } = node;
  return typeof pageNumber === 'number' && Number.isSafeInteger(pageNumber) && pageNumber >= 1 && [boxX, boxY, boxWidth, boxHeight].every(fraction)
    ? { pageNumber, boxX: boxX as number, boxY: boxY as number, boxWidth: boxWidth as number, boxHeight: boxHeight as number }
    : null;
};

const FACT_PAGE = 200;
// Only a name or birth date field can hold one; the rule in suggest-ties.ts decides which count.
// Found by stored field name, never by label (#1085): a tax line named in its printed words is no
// family fact. A form field's name is its label's slug (form-fields.ts).
export const T1_NAME_FIELDS: readonly string[] = ['t1.first_name', 't1.last_name', 't1.taxpayer_name', 't1.date_of_birth'];
export const NAME_FIELD = {
  or: [{ fieldName: { in: [...T1_NAME_FIELDS] } }, ...['name', 'nom', 'birth', 'naissance'].map((word) => ({ fieldName: { ilike: `t1.field_%${word}%` } }))],
};
const MAX_FACT_PAGES = 5;

export const suggestTiesDependenciesWith = (application: Client): SuggestTiesDependencies => ({
  readDocument: async (documentId) => {
    const [node] = nodesOf(
      await application.query({ extractedDocuments: { __args: { first: 1, filter: { id: { eq: documentId } } }, edges: { node: { id: true, personId: true, status: true, documentFamily: true } } } } as never),
      'extractedDocuments',
    );
    return node === undefined || typeof node.id !== 'string'
      ? undefined
      : { id: node.id, personId: textOrNull(node.personId), status: textOrNull(node.status), documentFamily: textOrNull(node.documentFamily) };
  },
  listLabelledFacts: async (documentId) =>
    (
      (await readAllPages(async (after) => {
        const answer = await application.query({
          extractedFacts: {
            __args: { first: FACT_PAGE, orderBy: [{ id: 'AscNullsLast' }], ...(after === undefined ? {} : { after }), filter: { and: [{ extractedDocumentId: { eq: documentId } }, NAME_FIELD] } },
            pageInfo: { hasNextPage: true, endCursor: true },
            edges: { node: { id: true, fieldLabel: true, extractedValue: true, editedValue: true, status: true, pageNumber: true, boxX: true, boxY: true, boxWidth: true, boxHeight: true } },
          },
        } as never);
        const pageInfo = asRecord(asRecord(asRecord(answer).extractedFacts).pageInfo);
        return { nodes: nodesOf(answer, 'extractedFacts'), hasNextPage: pageInfo.hasNextPage, endCursor: pageInfo.endCursor };
      }, MAX_FACT_PAGES))?.nodes ?? []
    ).map(
      (node): NameFact => ({
        id: String(node.id),
        fieldLabel: textOrNull(node.fieldLabel),
        extractedValue: textOrNull(node.extractedValue),
        editedValue: textOrNull(node.editedValue),
        status: textOrNull(node.status),
        box: boxOf(node),
      }),
    ),
  readPageWords: async (documentId, pageNumbers) => {
    try {
      const wanted = new Set(pageNumbers.map(pageWordsLabel));
      const files = (await readPageWords(application, documentId))?.filter((file) => wanted.has(file.label));
      if (files === undefined) return undefined;
      const maxBytes = Math.min(MAX_WORDS_FILE_BYTES, readIntakeLimits(process.env).maxFileBytes);
      const pages: WordsPage[] = [];
      for (const file of files) {
        const page = parsePageWordsFile(wordsFileWhole(await readStoredFile(file.url, maxBytes)));
        if (page !== undefined) pages.push(page);
      }
      return pages;
    } catch {
      return undefined;
    }
  },
  listPeople: async () => (await listPeople(application)).people.map((person) => ({ id: person.id, firstName: person.firstName, lastName: person.lastName })),
  listTies: async (documentId, personId) =>
    nodesOf(
      await application.query({
        familyTies: {
          __args: { first: 200, filter: { or: [{ sourceDocumentId: { eq: documentId } }, { personId: { eq: personId } }, { relativeId: { eq: personId } }] } },
          edges: { node: TIE_FIELDS },
        },
      } as never),
      'familyTies',
    )
      .map(toTie)
      .filter(isTie),
  createTie: async (tie) => {
    await application.mutation({
      createFamilyTie: {
        __args: {
          data: { name: tie.name, kind: tie.kind, birthDate: tie.birthDate, status: 'SUGGESTED', personId: tie.personId, relativeId: tie.relativeId, sourceDocumentId: tie.sourceDocumentId, sourceFactIds: tie.factIds },
        },
        id: true,
      },
    } as never);
  },
});
