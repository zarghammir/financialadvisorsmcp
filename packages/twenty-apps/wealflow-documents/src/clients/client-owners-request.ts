import { type DirectoryPerson } from '../company/org-tree-model.ts';
import { UUID } from '../review/review-decision.ts';
import { type CompanyFact, companiesByPerson, type OwnedCompany, ownersByCompany } from './client-companies.ts';
import { type Read } from './read-all.ts';

// #1132: the client header's Personal | Corporate pair. A person's page asks which companies they
// own; a company's page asks who owns it. Same rule as the Owners tab and the Clients cards.
export type OwnersSubject = 'person' | 'company';
export type ClientLink = { id: string; name: string };

export type ClientOwnersAnswer =
  | { ok: true; subject: OwnersSubject; links: ClientLink[]; complete: boolean }
  | { ok: false; code: 'no_member' | 'bad_request' | 'read_failed' };

// Reads only, as the caller. Each is undefined when the read was refused or failed.
export type ClientOwnersDependencies = {
  // a company's Schedule 50 rows, or every company's when companyId is null
  readOwnerFacts: (companyId: string | null) => Promise<Read<CompanyFact> | undefined>;
  readPeople: () => Promise<Read<DirectoryPerson> | undefined>;
  readCompanies: () => Promise<Read<OwnedCompany> | undefined>;
};

const refused = (code: 'no_member' | 'bad_request' | 'read_failed'): ClientOwnersAnswer => {
  console.warn(`client_owners_refused ${code}`);
  return { ok: false, code };
};

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

export const UNNAMED_PERSON = 'Unnamed person';
export const UNNAMED_COMPANY = 'Unnamed company';

const personName = (person: DirectoryPerson): string => `${person.firstName} ${person.lastName}`.trim() || UNNAMED_PERSON;
const byName = (left: ClientLink, right: ClientLink) => left.name.localeCompare(right.name) || (left.id < right.id ? -1 : 1);

// The contract the client header calls: {subject: 'person' | 'company', recordId}. It answers record
// ids and names only, never a Schedule 50 row's own words, and it writes nothing.
export const handleClientOwnersRequest = async ({
  body,
  actorId,
  dependencies,
}: {
  body: unknown;
  actorId: string | null;
  dependencies: ClientOwnersDependencies;
}): Promise<ClientOwnersAnswer> => {
  // Without a member Twenty would run the reads with the app's own access, which sees every record.
  if (actorId === null || actorId === '') return refused('no_member');
  const { subject, recordId } = asRecord(body);
  if ((subject !== 'person' && subject !== 'company') || typeof recordId !== 'string' || !UUID.test(recordId)) return refused('bad_request');

  const [facts, people, companies] = await Promise.all([
    dependencies.readOwnerFacts(subject === 'company' ? recordId : null),
    dependencies.readPeople(),
    dependencies.readCompanies(),
  ]);
  if (facts === undefined || people === undefined || companies === undefined) return refused('read_failed');
  // A cut-short read can miss a newer T2 or a second person of the same name, so it links nobody
  // (the Clients page's rule): the header then shows the plain tag, never a wrong owner.
  if (!facts.complete || !people.complete || !companies.complete) return { ok: true, subject, links: [], complete: false };

  const owners = ownersByCompany(facts.nodes, {
    people: people.nodes,
    companies: companies.nodes.map((company) => ({ id: company.id, name: company.name, businessNumber: null })),
  });
  if (subject === 'company') {
    const ownerIds = new Set(owners.get(recordId) ?? []);
    const links = people.nodes.filter((person) => ownerIds.has(person.id)).map((person) => ({ id: person.id, name: personName(person) }));
    return { ok: true, subject, links: links.sort(byName), complete: true };
  }
  const named = companies.nodes.map((company) => ({ id: company.id, name: company.name.trim() || UNNAMED_COMPANY }));
  const links = (companiesByPerson(owners, named).get(recordId) ?? []).map((company) => ({ id: company.id, name: company.name }));
  return { ok: true, subject, links: links.sort(byName), complete: true };
};
