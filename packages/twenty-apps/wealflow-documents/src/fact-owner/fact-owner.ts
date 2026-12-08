// No server imports here: the facts pane may bundle this file into the browser.
import { FACT_SUBJECTS, isFactSubject } from './fact-subject.ts';

export type FactOwnerLinks = {
  personId?: string | null;
  companyId?: string | null;
};

export type FactOwnerInput = FactOwnerLinks & {
  subject?: string | null;
  partyIndex?: number | null;
};

export type FactOwnerRefusal = {
  code: 'two_owners' | 'unknown_subject' | 'party_index_missing' | 'party_index_not_party';
};

// Twenty reads an emptied relation back as '' or null.
const isLinked = (id: string | null | undefined): boolean => typeof id === 'string' && id.trim() !== '';

export const hasTwoOwners = (fact: FactOwnerLinks): boolean => isLinked(fact.personId) && isLinked(fact.companyId);

export const checkFactOwner = (fact: FactOwnerInput): FactOwnerRefusal | undefined => {
  if (hasTwoOwners(fact)) return { code: 'two_owners' };

  const subject = fact.subject ?? null;
  if (subject !== null && !isFactSubject(subject)) return { code: 'unknown_subject' };

  const hasPartyIndex = fact.partyIndex !== null && fact.partyIndex !== undefined;
  if (subject === FACT_SUBJECTS.PARTY) {
    const partyIndex = fact.partyIndex;
    return typeof partyIndex === 'number' && Number.isSafeInteger(partyIndex) && partyIndex >= 1
      ? undefined
      : { code: 'party_index_missing' };
  }
  return hasPartyIndex ? { code: 'party_index_not_party' } : undefined;
};
