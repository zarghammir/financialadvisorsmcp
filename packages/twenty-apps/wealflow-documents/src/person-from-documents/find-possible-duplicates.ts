import { compareFingerprints, type SinFingerprint } from '../sin-fingerprint/sin-fingerprint.ts';
import { normalizeFullName, normalizeStoredDate } from './approved-person-values.ts';

export type MatchedFact = 'sin' | 'fullName' | 'dateOfBirth' | 'email';

export type ExistingPerson = {
  id: string;
  firstName: string;
  lastName: string;
  // #671: only one whose seal holds for this person
  sinFingerprint?: SinFingerprint;
  dateOfBirth: string | null;
  primaryEmail: string | null;
};

export type CandidateIdentity = {
  firstName: string;
  lastName: string;
  sinFingerprint?: SinFingerprint;
  dateOfBirth?: string;
  email?: string;
};

// The SIN is never named by value: the screen gets only "sin" in matchedFacts.
export type PossibleDuplicate = {
  personId: string;
  displayName: string;
  level: 'strong' | 'likely';
  matchedFacts: MatchedFact[];
};

// The the product rule (#531): an equal SIN is strong, full name plus date of birth is likely, and an
// equal email only ranks a match higher; on its own it is never a match.
export const findPossibleDuplicates = (
  candidate: CandidateIdentity,
  existingPeople: ExistingPerson[],
): PossibleDuplicate[] => {
  const candidateName = normalizeFullName(`${candidate.firstName} ${candidate.lastName}`);
  const candidateDateOfBirth =
    candidate.dateOfBirth === undefined ? undefined : normalizeStoredDate(candidate.dateOfBirth);
  const matches: PossibleDuplicate[] = [];

  for (const person of existingPeople) {
    const sameSin = compareFingerprints(candidate.sinFingerprint, person.sinFingerprint) === 'same';
    const sameName =
      candidateName !== '' &&
      normalizeFullName(`${person.firstName} ${person.lastName}`) === candidateName;
    const sameDateOfBirth =
      candidateDateOfBirth !== undefined &&
      person.dateOfBirth !== null &&
      normalizeStoredDate(person.dateOfBirth) === candidateDateOfBirth;
    const sameEmail =
      candidate.email !== undefined &&
      (person.primaryEmail ?? '').trim().toLowerCase() === candidate.email;

    const isLikely = sameName && sameDateOfBirth;
    if (!sameSin && !isLikely) continue;

    const matchedFacts: MatchedFact[] = [];
    if (sameSin) matchedFacts.push('sin');
    if (sameName) matchedFacts.push('fullName');
    if (sameDateOfBirth) matchedFacts.push('dateOfBirth');
    if (sameEmail) matchedFacts.push('email');

    matches.push({
      personId: person.id,
      displayName: `${person.firstName} ${person.lastName}`.trim(),
      level: sameSin ? 'strong' : 'likely',
      matchedFacts,
    });
  }

  const rank = (match: PossibleDuplicate) =>
    (match.level === 'strong' ? 2 : 0) + (match.matchedFacts.includes('email') ? 1 : 0);
  return matches.sort(
    (left, right) => rank(right) - rank(left) || left.personId.localeCompare(right.personId),
  );
};
