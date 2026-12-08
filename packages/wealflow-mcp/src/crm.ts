import type { WealFlowConfig } from './config.ts';

const REQUEST_TIMEOUT_MS = 10000;

export type RawRecord = Record<string, unknown>;

const toText = (value: unknown): string => {
  return typeof value === 'string' ? value : '';
};

const toNullableText = (value: unknown): string | null => {
  return typeof value === 'string' ? value : null;
};

const isRecord = (value: unknown): value is RawRecord => {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
};

const buildUrl = (base: string, path: string): string => {
  return `${base.replace(/\/+$/, '')}${path}`;
};

const crmFetch = async (config: WealFlowConfig, path: string): Promise<unknown> => {
  const headers: Record<string, string> = {};
  if (config.apiKey !== undefined) headers.Authorization = `Bearer ${config.apiKey}`;
  const response = await fetch(buildUrl(config.apiUrl, path), {
    headers,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  // Name the path and status only: a response body can hold client data.
  if (!response.ok) throw new Error(`CRM request to ${path} failed with status ${response.status}`);
  return response.json();
};

const PAGE_SIZE = 200;
const MAX_PAGES = 25;

// Twenty answers { data: { <plural>: [...] }, pageInfo: { hasNextPage, endCursor } } and pages by cursor.
const readCollection = async (config: WealFlowConfig, collection: string, fields: string): Promise<RawRecord[]> => {
  const records: RawRecord[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const after = cursor === null ? '' : `&starting_after=${encodeURIComponent(cursor)}`;
    const body = await crmFetch(config, `/rest/${collection}?limit=${PAGE_SIZE}&fields=${encodeURIComponent(fields)}${after}`);
    if (!isRecord(body) || !isRecord(body.data) || !Array.isArray(body.data[collection])) {
      throw new Error(`CRM response for ${collection} had an unexpected shape`);
    }
    for (const item of body.data[collection] as unknown[]) {
      if (isRecord(item)) records.push(item);
    }
    const pageInfo = isRecord(body.pageInfo) ? body.pageInfo : {};
    if (pageInfo.hasNextPage !== true || typeof pageInfo.endCursor !== 'string') return records;
    cursor = pageInfo.endCursor;
  }
  throw new Error(`CRM collection ${collection} has more than ${MAX_PAGES * PAGE_SIZE} records`);
};

// Ask only for the fields the tools use, so page words, images, fingerprints and fact values never enter this process.
const readPeople = async (config: WealFlowConfig): Promise<RawRecord[]> => readCollection(config, 'people', 'id,name,city');
const readDocuments = async (config: WealFlowConfig): Promise<RawRecord[]> => readCollection(config, 'extractedDocuments', 'id,person,status');
const readFacts = async (config: WealFlowConfig): Promise<RawRecord[]> => readCollection(config, 'extractedFacts', 'id,person,status');

export type CrmPersonSummary = {
  id: string;
  displayName: string;
  city: string;
  documentsByStatus: Record<string, number>;
  factsWaiting: number;
};

export type CrmDocumentCounts = {
  clientId: string;
  byStatus: Record<string, number>;
  total: number;
  factsWaiting: number;
};

export type CrmOverview = {
  documentsReadyForCheck: number;
  factsWaiting: number;
  news: string;
};

export type CrmClient = {
  findClients: (query: string) => Promise<CrmPersonSummary[]>;
  documentCounts: (clientId: string) => Promise<CrmDocumentCounts>;
  overview: () => Promise<CrmOverview>;
};

const personDisplayName = (person: RawRecord): string => {
  // Twenty stores a person's name as { firstName, lastName }.
  const name = isRecord(person.name) ? person.name : person;
  const firstName = toText(name.firstName).trim();
  const lastName = toText(name.lastName).trim();
  const full = [firstName, lastName].filter((part) => part !== '').join(' ');
  return full !== '' ? full : 'Unnamed';
};

const documentsByPersonAndStatus = (documents: readonly RawRecord[], personId: string): Record<string, number> => {
  const counts: Record<string, number> = {};
  for (const document of documents) {
    if (toNullableText(document.personId) !== personId) continue;
    const status = toText(document.status);
    counts[status] = (counts[status] ?? 0) + 1;
  }
  return counts;
};

const countFactsWaitingByPerson = (facts: readonly RawRecord[], personId: string): number => {
  return facts.reduce((count, fact) => {
    return count + (toNullableText(fact.personId) === personId && toText(fact.status) === 'PENDING' ? 1 : 0);
  }, 0);
};

export const createCrmClient = (config: WealFlowConfig): CrmClient => {
  const findClients = async (query: string): Promise<CrmPersonSummary[]> => {
    const people = await readPeople(config);
    const documents = await readDocuments(config);
    const facts = await readFacts(config);
    const needle = query.trim().toLowerCase();
    return people
      .filter((person) => personDisplayName(person).toLowerCase().includes(needle))
      .slice(0, 10)
      .map((person) => {
        const id = toText(person.id);
        return {
          id,
          displayName: personDisplayName(person),
          city: toText(person.city),
          documentsByStatus: documentsByPersonAndStatus(documents, id),
          factsWaiting: countFactsWaitingByPerson(facts, id),
        };
      });
  };

  const documentCounts = async (clientId: string): Promise<CrmDocumentCounts> => {
    const documents = await readDocuments(config);
    const facts = await readFacts(config);
    const byStatus: Record<string, number> = {};
    let total = 0;
    for (const document of documents) {
      if (toNullableText(document.personId) !== clientId) continue;
      const status = toText(document.status);
      byStatus[status] = (byStatus[status] ?? 0) + 1;
      total += 1;
    }
    return { clientId, byStatus, total, factsWaiting: countFactsWaitingByPerson(facts, clientId) };
  };

  const overview = async (): Promise<CrmOverview> => {
    const documents = await readDocuments(config);
    const facts = await readFacts(config);
    const documentsReadyForCheck = documents.reduce((count, document) => {
      return count + (toText(document.status) === 'READY' ? 1 : 0);
    }, 0);
    const factsWaiting = facts.reduce((count, fact) => {
      return count + (toText(fact.status) === 'PENDING' ? 1 : 0);
    }, 0);
    return {
      documentsReadyForCheck,
      factsWaiting,
      news: `${documentsReadyForCheck} document(s) ready for check, ${factsWaiting} fact(s) waiting`,
    };
  };

  return { findClients, documentCounts, overview };
};
