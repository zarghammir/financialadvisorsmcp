import { asRecord, type Client } from '../company/twenty-company-dependencies.ts';
import {
  type ApprovedPerson,
  nameWordsWithin,
  normalizeDateOfBirth,
  normalizeFullName,
  normalizeStoredDate,
  splitFullName,
} from '../person-from-documents/approved-person-values.ts';
import { type ExistingPerson } from '../person-from-documents/find-possible-duplicates.ts';
import { planPersonFill } from '../person-from-documents/handle-person-request.ts';
import { listPeople, personDependenciesWith } from '../person-from-documents/twenty-person-dependencies.ts';
import { FILER_PAGE_NOT_SEEN, SEVERAL_FILERS } from '../sin-fingerprint/filer-fingerprint.ts';
import { KEY_ID_SHAPE, readSealedFingerprint, sealFingerprint } from '../sin-fingerprint/sin-fingerprint.ts';
import { type NameMatch, type SubjectAdapter, type SureValues } from './attach-engine.ts';
import { linkDocumentWith } from './twenty-attach.ts';

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Same after case, accents, punctuation and word order is "same"; every word of one inside the other
// (a middle name left out) is "similar". A blank stored name is "empty", never similar.
export const nameMatchByWords = (read: string, stored: string): NameMatch => {
  const [readWords, storedWords] = [normalizeFullName(read), normalizeFullName(stored)];
  if (storedWords === '') return 'empty';
  if (readWords === '') return 'differs';
  if (readWords === storedWords) return 'same';
  return nameWordsWithin(read, stored) || nameWordsWithin(stored, read) ? 'similar' : 'differs';
};

// A first or last name that is not inside the full name read beside it is the name read two ways.
// A date it cannot read and an email that is not one are left out; the name still counts.
export const personFromSure = (sure: SureValues): { ok: true; person: ApprovedPerson } | { ok: false; code: 'no_name' | 'name_unsure' } => {
  const fullName = sure.values.get('fullName');
  for (const part of [sure.values.get('firstName'), sure.values.get('lastName')]) {
    if (fullName !== undefined && part !== undefined && !nameWordsWithin(part, fullName)) return { ok: false, code: 'name_unsure' };
  }
  const split = fullName === undefined ? undefined : splitFullName(fullName);
  const firstName = sure.values.get('firstName') ?? split?.firstName ?? '';
  const lastName = sure.values.get('lastName') ?? split?.lastName ?? '';
  if (firstName === '' && lastName === '') return { ok: false, code: 'no_name' };
  const dateOfBirth = sure.values.get('dateOfBirth');
  const email = sure.values.get('email')?.toLowerCase();
  return {
    ok: true,
    person: {
      firstName,
      lastName,
      dateOfBirth: dateOfBirth === undefined ? undefined : normalizeDateOfBirth(dateOfBirth),
      email: email !== undefined && EMAIL_SHAPE.test(email) ? email : undefined,
      personFields: {},
      usedFactIds: [],
    },
  };
};

const fullNameOf = (person: { firstName: string; lastName: string }) => `${person.firstName} ${person.lastName}`.trim();

// #1152: a person made from a name alone. Never a reader key's shape, so it is never sealed as a SIN.
export const PERSON_NAME_SPACE = 'person-name';
export const personNameIdentity = (readName: string) => ({ key: normalizeFullName(readName), space: PERSON_NAME_SPACE });

// Both sides hold a date of birth and they differ: the same name is not the same person for sure.
export const birthDateConflict = (person: Pick<ExistingPerson, 'dateOfBirth'>, sure: SureValues): 'birth_date_differs' | null => {
  const read = sure.values.get('dateOfBirth');
  const readDate = read === undefined ? undefined : normalizeDateOfBirth(read);
  const storedDate = person.dateOfBirth === null ? undefined : normalizeStoredDate(person.dateOfBirth);
  return readDate !== undefined && storedDate !== undefined && readDate !== storedDate ? 'birth_date_differs' : null;
};

// The identity is the reader's SIN fingerprint, sealed to the record it sits on (#671); one whose seal
// fails counts as none. The space is the reader key, so fingerprints under two keys are never compared.
export const personSubject = (application: Client, sealKey: string | undefined): SubjectAdapter<ExistingPerson> => {
  const shared = personDependenciesWith(application, application, async () => false, sealKey);
  const link = linkDocumentWith(application);
  return {
    identityField: 'sinFingerprint',
    compareAs: (role, value) =>
      role === 'dateOfBirth' ? (normalizeDateOfBirth(value) ?? value) : role === 'email' ? value.toLowerCase() : normalizeFullName(value),
    readName: (sure) => {
      const read = personFromSure(sure);
      return read.ok ? { ok: true, name: fullNameOf(read.person) } : read;
    },
    // the reading's own word for why it chose no filer, when it left one (#1048)
    identityOf: (_sure, document) => {
      const stored = document.values.sinFingerprint;
      const fingerprint = readSealedFingerprint(document.id, stored, sealKey);
      if (fingerprint !== undefined) return { ok: true, key: fingerprint.hash, space: fingerprint.keyId };
      return { ok: false, reason: stored === SEVERAL_FILERS ? 'several_filers' : stored === FILER_PAGE_NOT_SEEN ? 'filer_page_not_seen' : 'no_fingerprint' };
    },
    listCandidates: async () => {
      const list = await listPeople(application);
      if (!list.complete) return { records: [], complete: false };
      const stored = await shared.readPeopleFingerprints(list.people.map(({ id }) => id));
      const records = list.people.map((person) => {
        const sinFingerprint = readSealedFingerprint(person.id, stored.get(person.id), sealKey);
        return sinFingerprint === undefined ? person : { ...person, sinFingerprint };
      });
      return { records, complete: list.complete };
    },
    recordId: (person) => person.id,
    candidateKey: (person) => (person.sinFingerprint === undefined ? null : { key: person.sinFingerprint.hash, space: person.sinFingerprint.keyId }),
    candidateName: fullNameOf,
    nameMatch: nameMatchByWords,
    nameIdentity: personNameIdentity,
    conflictWith: birthDateConflict,
    create: async (sure, fixedId, identity) => {
      const read = personFromSure(sure);
      if (!read.ok || sealKey === undefined || identity.space === undefined) throw new Error('person_not_sure');
      const byName = identity.space === PERSON_NAME_SPACE;
      if (byName ? identity.key !== normalizeFullName(fullNameOf(read.person)) : !KEY_ID_SHAPE.test(identity.space)) throw new Error('person_not_sure');
      const { firstName, lastName, email, dateOfBirth } = read.person;
      const data = {
        id: fixedId,
        name: { firstName, lastName },
        ...(email !== undefined ? { emails: { primaryEmail: email } } : {}),
        ...(dateOfBirth !== undefined ? { dateOfBirth } : {}),
        // stored from the start, so the next file with this SIN finds this person
        ...(byName ? {} : { sinFingerprint: sealFingerprint(fixedId, { keyId: identity.space, hash: identity.key }, sealKey) }),
      };
      const answer = await application.mutation({ createPerson: { __args: { data }, id: true } } as never);
      const createdId = asRecord(asRecord(answer).createPerson).id;
      if (typeof createdId !== 'string') throw new Error('person_not_created');
      return createdId;
    },
    link: (documentId, personId, setBy) => link(documentId, 'personId', personId, setBy),
    // The advisor button's own plan: only empty fields, each re-checked as still empty on write.
    fill: async (person, sure) => {
      const read = personFromSure(sure);
      if (!read.ok) return { filled: 0, complete: true };
      const { patch } = planPersonFill(person, read.person);
      const filled = Object.keys(patch).length;
      if (filled === 0) return { filled, complete: true };
      return { filled, complete: await shared.updatePerson(person.id, patch) };
    },
  };
};
