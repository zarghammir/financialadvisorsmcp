import { type Directory, linkedHolders, type OrgFact, shareholdersFrom } from '../company/org-tree-model.ts';
import { type Read } from './read-all.ts';

// Which person owns which company, by the Owners tab's own rule: the latest T2's Schedule 50
// holders, each linked to exactly one person by name. Nothing is stored; it is read each time.
export type OwnedCompany = { id: string; name: string };

export type CompanyFact = OrgFact & { companyId: string | null };

export const ownersByCompany = (facts: readonly CompanyFact[], directory: Directory): Map<string, string[]> => {
  const factsByCompany = new Map<string, CompanyFact[]>();
  for (const fact of facts) {
    if (fact.companyId === null) continue;
    factsByCompany.set(fact.companyId, [...(factsByCompany.get(fact.companyId) ?? []), fact]);
  }
  const owners = new Map<string, string[]>();
  for (const [companyId, own] of factsByCompany) {
    const shareholders = shareholdersFrom(own);
    if (shareholders === null) continue;
    const people = linkedHolders(shareholders, directory).flatMap(({ link }) => (link?.target.objectNameSingular === 'person' ? [link.target.id] : []));
    if (people.length > 0) owners.set(companyId, [...new Set(people)]);
  }
  return owners;
};

export type OwnersRead = { read: boolean; owners: Map<string, string[]> };

// A failed or capped read is no read: a capped one can lose a company's newest T2, so the older
// one would name a former owner. Until it reads whole, nobody gets Corporate and every company keeps its card.
export const ownersFromRead = (facts: Read<CompanyFact> | null, directory: Directory): OwnersRead =>
  facts === null || !facts.complete ? { read: false, owners: new Map() } : { read: true, owners: ownersByCompany(facts.nodes, directory) };

export const companiesByPerson =(owners: ReadonlyMap<string, readonly string[]>, companies: readonly OwnedCompany[]): Map<string, OwnedCompany[]> => {
  const byPerson = new Map<string, OwnedCompany[]>();
  for (const company of [...companies].sort((left, right) => left.name.localeCompare(right.name))) {
    for (const personId of owners.get(company.id) ?? []) byPerson.set(personId, [...(byPerson.get(personId) ?? []), company]);
  }
  return byPerson;
};

// "3 people · 1 company": the family's size and the companies its members own, under the card's name.
export const familyLineWords = (card: { members: readonly { id: string }[] }, byPerson: ReadonlyMap<string, readonly OwnedCompany[]>): string => {
  const people = card.members.length;
  const companies = new Set(card.members.flatMap((member) => (byPerson.get(member.id) ?? []).map((company) => company.id))).size;
  const words = [`${people} ${people === 1 ? 'person' : 'people'}`];
  if (companies > 0) words.push(`${companies} ${companies === 1 ? 'company' : 'companies'}`);
  return words.join(' · ');
};
