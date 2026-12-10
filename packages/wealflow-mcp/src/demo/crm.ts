import type { CrmClient, CrmDocumentCounts, CrmPersonSummary } from '../crm.ts';
import { memoryNameSource, searchClients, SHOWN_LIMIT, UUID } from '../finder.ts';
import { createdClient, createdClients, demoFiledOn } from './created.ts';
import { demoDetailsFor } from './edits.ts';

// Demo mode (WEALFLOW_MCP_DEMO=1): the made-up Chen family from the approved page mockups, to try the pages with.
// It stands in for the CRM client, so no tool reaches the CRM. No real person, no long digit run.
// The firm: Wei and Lin Chen (spouses), Amy and Ben (dependants), and Chen Holdings Ltd (a company; find_client
// finds it too since #1323). Their documents, values and lines to check are the client page's (ui/demo/client.ts).
// #1325: every count here (documents by status, lines to check, the firm's totals) is counted each time from those, so
// find_client, document_status, what_needs_me, Today and the client pages agree, also after a Check values or Edit save.
const demoId = (tag: string): string => `${tag}-c4e0-4d3e-8a00-deadbeefcafe`;

type DemoPerson = CrmPersonSummary & { firstName: string; lastName: string };

// The counts are filled in when asked (live, below), never kept here.
const person = (tag: string, firstName: string): DemoPerson => ({
  id: demoId(tag),
  kind: 'person',
  firstName,
  lastName: 'Chen',
  displayName: `${firstName} Chen`,
  city: 'Burnaby',
  documentsByStatus: {},
  factsWaiting: 0,
});

export const DEMO_PEOPLE: readonly DemoPerson[] = [
  person('cee00001', 'Wei'),
  person('cee00002', 'Lin'),
  person('cee00003', 'Amy'),
  person('cee00004', 'Ben'),
];

// The company keeps the id the client page's demo has always given it (ui/demo/client.ts).
export const DEMO_COMPANIES: readonly CrmPersonSummary[] = [
  { id: 'c4e70005-c4e7-4ade-8b0c-deadbeefcafe', kind: 'company', displayName: 'Chen Holdings Ltd', city: 'Vancouver', documentsByStatus: {}, factsWaiting: 0 },
];

// #1309: a name or city changed on the demo Edit page shows here too, in the same server process.
const current = (item: DemoPerson): DemoPerson => {
  const edits = demoDetailsFor(item.id);
  const firstName = edits.firstName ?? item.firstName;
  const lastName = edits.lastName ?? item.lastName;
  return { ...item, firstName, lastName, displayName: [firstName, lastName].filter((part) => part !== '').join(' '), city: edits.city ?? item.city };
};

const summary = ({ firstName: _first, lastName: _last, ...rest }: DemoPerson): CrmPersonSummary => structuredClone(rest);

// The demo names, for the one client finder (src/finder.ts): the same rule as on the CRM.
// A company renamed on the demo Edit page shows its new name too.
const currentCompany = (item: CrmPersonSummary): CrmPersonSummary => {
  const name = demoDetailsFor(item.id).companyName;
  return name === undefined || name.trim() === '' ? item : { ...item, displayName: name };
};

// #1295: a client made on the demo New client page, as it reads now (after any demo edit), with no documents yet.
const textOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const createdSummary = (id: string): CrmPersonSummary | undefined => {
  const made = createdClient(id);
  if (made === undefined) return undefined;
  const record = made.record;
  if (made.kind === 'company') {
    const address = typeof record.address === 'object' && record.address !== null ? record.address as Record<string, unknown> : {};
    return currentCompany({ id: String(record.id), kind: 'company', displayName: textOf(record.name), city: textOf(address.addressCity), documentsByStatus: {}, factsWaiting: 0 });
  }
  const name = typeof record.name === 'object' && record.name !== null ? record.name as Record<string, unknown> : {};
  return summary(current({ id: String(record.id), kind: 'person', firstName: textOf(name.firstName), lastName: textOf(name.lastName), displayName: '', city: textOf(record.city), documentsByStatus: {}, factsWaiting: 0 }));
};
const createdPeople = (): DemoPerson[] => createdClients('person').map((record) => {
  const name = typeof record.name === 'object' && record.name !== null ? record.name as Record<string, unknown> : {};
  return current({ id: String(record.id), kind: 'person', firstName: textOf(name.firstName), lastName: textOf(name.lastName), displayName: '', city: textOf(record.city), documentsByStatus: {}, factsWaiting: 0 });
});
const createdCompanies = (): CrmPersonSummary[] => createdClients('company').map((record) => createdSummary(String(record.id))).filter((item) => item !== undefined);

// The demo names as they read now (after any demo edit, with any client made on the New client page), for the one
// client finder (src/finder.ts).
export const DEMO_NAMES = memoryNameSource(
  () => [...DEMO_PEOPLE.map(current), ...createdPeople()].map((item) => ({ id: item.id, name: { firstName: item.firstName, lastName: item.lastName } })),
  () => [...DEMO_COMPANIES.map(currentCompany), ...createdCompanies()].map((item) => ({ id: item.id, name: item.displayName })),
  // #1366: the demo family's ties, loaded when asked (the client page's demo reads this file: no import loop)
  async (personId) => (await import('../ui/demo/client.ts')).demoRelatives(personId),
);

// #1297: a document filed on the demo Match page counts as one more read document of its client.
const withFiled = (item: CrmPersonSummary): CrmPersonSummary => {
  const filed = demoFiledOn(item.id).length;
  if (filed === 0) return item;
  return { ...item, documentsByStatus: { ...item.documentsByStatus, READY: (item.documentsByStatus.READY ?? 0) + filed } };
};

const byId = (id: string): CrmPersonSummary | undefined => {
  const wanted = id.trim().toLowerCase();
  const found = DEMO_PEOPLE.find((item) => item.id === wanted);
  if (found !== undefined) return withFiled(summary(current(found)));
  const company = DEMO_COMPANIES.find((item) => item.id === wanted);
  if (company !== undefined) return withFiled(currentCompany(company));
  const made = createdSummary(wanted);
  return made === undefined ? undefined : withFiled(made);
};

// The client page's demo reads this file's people, so it is loaded only when a count is asked for (no import loop).
const demoPages = async () => ({ ...(await import('../ui/demo/client.ts')), ...(await import('../ui/demo/today.ts')) });

// One client's counts as the client page has them now.
const live = async (item: CrmPersonSummary): Promise<CrmPersonSummary> => {
  const counts = await (await demoPages()).demoClientCounts(item.kind, item.id);
  return { ...structuredClone(item), ...counts };
};

export const createDemoCrmClient = (): CrmClient => ({
  findClients: async (query) => {
    // #1344: a client id finds that client
    if (UUID.test(query.trim())) {
      const one = byId(query);
      return { clients: one === undefined ? [] : [structuredClone(one)], more: false, suggestions: [] };
    }
    const search = await searchClients(DEMO_NAMES, query);
    const shown = (candidates: typeof search.matches) => candidates.map((candidate) => byId(String(candidate.record.id))).filter((item) => item !== undefined);
    return {
      clients: await Promise.all(shown(search.matches.slice(0, SHOWN_LIMIT)).map(live)),
      more: search.matches.length > SHOWN_LIMIT,
      suggestions: shown(search.suggestions).map((item) => item.displayName),
      ignored: search.ignored,
      unsure: search.unsure,
      initial: search.initial,
      suffix: search.suffix,
    };
  },
  documentCounts: async (clientId): Promise<CrmDocumentCounts> => {
    const found = byId(clientId);
    if (found === undefined) throw new Error('clientId must be a client id as find_client returns it');
    const counted = await live(found);
    const byStatus = counted.documentsByStatus;
    return { clientId: found.id, kind: found.kind, byStatus, total: Object.values(byStatus).reduce((sum, count) => sum + count, 0), factsWaiting: counted.factsWaiting };
  },
  overview: async () => (await demoPages()).demoOverview(),
});
