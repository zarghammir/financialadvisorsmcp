import { checkFactOwner } from '../fact-owner/fact-owner.ts';
import { FACT_SUBJECTS } from '../fact-owner/fact-subject.ts';

export type AttachPersonFact = {
  id: string;
  subject: string | null;
  partyIndex: number | null;
  personId: string | null;
  companyId: string | null;
};

export type AttachPersonFactsDependencies = {
  // Undefined when the document is gone.
  readDocumentPersonId: (documentId: string) => Promise<string | null | undefined>;
  // The document's holder facts with no company, owned by ownerId, or by nobody when it is null.
  listHolderFacts: (documentId: string, ownerId: string | null, first: number) => Promise<AttachPersonFact[]>;
  // The owner of one holder fact with no company whose owner is not in exceptIds: null when it has none,
  // undefined when there is no such fact.
  findHolderFactOwner: (documentId: string, exceptIds: string[]) => Promise<string | null | undefined>;
  // Filtered on the fact still being this document's holder fact, fromId's (or nobody's), with no company;
  // false when it changed by then.
  setFactPerson: (factId: string, documentId: string, fromId: string | null, personId: string) => Promise<boolean>;
};

export type AttachPersonOutcome =
  | { outcome: 'attached' | 'skip'; count: number }
  | { outcome: 'jobFailed'; count: number; code: string };

export const ATTACH_PERSON_PAGE_SIZE = 200;
const PERSON_FIELD_NAMES = ['person', 'personId'];
// A person set while the document is still read gets facts that land after, so READY runs this again.
export const ATTACH_PERSON_TRIGGER_FIELD_NAMES = [...PERSON_FIELD_NAMES, 'status'] as const;
const READY = 'READY';
const MAX_ROUNDS = 50;

const isLinked = (id: string | null | undefined): id is string => typeof id === 'string' && id.trim() !== '';

// How many times the job follows a document whose person changes while it writes.
const MAX_FOLLOWS = 5;

const isHolderFactOf = (ownerId: string | null) => (fact: AttachPersonFact) =>
  fact.subject === FACT_SUBJECTS.HOLDER && (fact.personId ?? null) === ownerId && !isLinked(fact.companyId);

// Moves the document's holder facts from ownerId (null: no owner) to personId, page by page.
const moveFacts = async (
  documentId: string,
  ownerId: string | null,
  personId: string,
  dependencies: AttachPersonFactsDependencies,
): Promise<{ count: number; code?: string }> => {
  let count = 0;
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const page = await dependencies.listHolderFacts(documentId, ownerId, ATTACH_PERSON_PAGE_SIZE);
    const facts = page.filter(isHolderFactOf(ownerId));
    for (const fact of facts) {
      const refusal = checkFactOwner({ subject: fact.subject, partyIndex: fact.partyIndex, personId, companyId: null });
      if (refusal !== undefined) return { count, code: refusal.code };
    }
    let written = 0;
    for (const fact of facts) {
      if (await dependencies.setFactPerson(fact.id, documentId, ownerId, personId)) written += 1;
    }
    count += written;
    if (page.length < ATTACH_PERSON_PAGE_SIZE || written === 0) break;
  }
  return { count };
};

// Cleared, then set: the second change has no previous person, so the facts would stay on the first.
// When every holder fact is owned and all by one other person, that person stands in as the previous one.
const soleOtherOwner = async (
  documentId: string,
  target: string,
  dependencies: AttachPersonFactsDependencies,
): Promise<string | undefined> => {
  const other = await dependencies.findHolderFactOwner(documentId, [target]);
  if (!isLinked(other)) return undefined;
  return (await dependencies.findHolderFactOwner(documentId, [target, other])) === undefined ? other : undefined;
};

// Facts copy the document's person when read (extract-document.ts), so a person set later leaves them
// owner-less, and a person changed from A to B leaves them on A (#531, #767). Both go to the person the
// document has when the job runs. A fact owned by anyone else never moves. README, "Which person".
export const runAttachPersonFacts = async (
  {
    documentId,
    personId,
    previousPersonId,
    status,
    updatedFields,
  }: {
    documentId: string;
    personId: string | null | undefined;
    previousPersonId?: string | null;
    status: string | null | undefined;
    updatedFields: readonly string[];
  },
  dependencies: AttachPersonFactsDependencies,
): Promise<AttachPersonOutcome> => {
  const personChanged = updatedFields.some((field) => PERSON_FIELD_NAMES.includes(field));
  const becameReady = updatedFields.includes('status') && status === READY;
  if (!isLinked(personId) || (!personChanged && !becameReady)) return { outcome: 'skip', count: 0 };
  let target = await dependencies.readDocumentPersonId(documentId);
  if (!isLinked(target)) {
    console.log('attach_person_facts skip no_person');
    return { outcome: 'skip', count: 0 };
  }

  const previous = !personChanged
    ? undefined
    : isLinked(previousPersonId)
      ? previousPersonId
      : await soleOtherOwner(documentId, target, dependencies);
  let owners: (string | null)[] = [null, ...(isLinked(previous) ? [previous] : [])];
  let count = 0;
  for (let follow = 0; follow < MAX_FOLLOWS; follow += 1) {
    for (const ownerId of owners.filter((owner) => owner !== target)) {
      const moved = await moveFacts(documentId, ownerId, target, dependencies);
      count += moved.count;
      if (moved.code !== undefined) {
        console.warn(`attach_person_facts jobFailed ${moved.code} attached=${count}`);
        return { outcome: 'jobFailed', count, code: moved.code };
      }
    }
    // A person changed while this wrote: what landed on the old one follows to the new one. A person
    // cleared meanwhile stops it, so nothing is left on nobody.
    const now = await dependencies.readDocumentPersonId(documentId);
    if (now === target || !isLinked(now)) break;
    owners = [null, target];
    target = now;
  }
  console.log(`attach_person_facts attached=${count}`);
  return { outcome: 'attached', count };
};
