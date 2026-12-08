import { CoreApiClient } from 'twenty-client-sdk/core';
import { type DatabaseEventPayload, type ObjectRecordUpdateEvent } from 'twenty-sdk/define';

import { FAMILY_NOTES, familyNote } from './family-note.ts';
import { FAMILY_NOT_PICKED } from './family-not-picked.ts';
import { type FamilyReason } from './family.ts';

// A person's pick (#521 PR B, rulings 74 and 137): any family change that does not set its own
// source in the same write is a person's, before or after the sort. Only the rules' write sets
// familySource with the family, and the UI cannot edit familySource, so no seal is needed.
// Put back to UNKNOWN, a held document waits again with its sentence, rebuilt from the reason and
// page the record still carries (ruling 141). README, "Sorting documents".

type Client = { mutation: (request: never) => Promise<unknown> };

type PickRecord = {
  id?: unknown;
  documentFamily?: unknown;
  familySource?: unknown;
  familyReason?: unknown;
  familyMixedFromPage?: unknown;
};

// note: the sentence to write again, only on a reset to UNKNOWN of a document the rules held
export type PersonPick = { documentId: string; family: string; note?: string };

const asRecord = (value: unknown): PickRecord | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as PickRecord) : undefined;

// Twenty reads a select never set as null; UNKNOWN is its default
const familyOf = (record: PickRecord): string => (typeof record.documentFamily === 'string' ? record.documentFamily : 'UNKNOWN');

const noteOf = (record: PickRecord): string | undefined => {
  const reason = record.familyReason;
  if (typeof reason !== 'string' || !Object.prototype.hasOwnProperty.call(FAMILY_NOTES, reason)) return undefined;
  const page = typeof record.familyMixedFromPage === 'number' ? record.familyMixedFromPage : null;
  return familyNote(reason as FamilyReason, page);
};

export const pickFromEvent = (properties: { before?: unknown; after?: unknown }): PersonPick | undefined => {
  const before = asRecord(properties.before);
  const after = asRecord(properties.after);
  if (before === undefined || after === undefined || typeof after.id !== 'string') return undefined;
  // a family a person clears ("No Document family") is a reset even from UNKNOWN: stored as null, it
  // would leave "Documents to sort" for good (ruling 147). Null to UNKNOWN is no pick: both mean not picked.
  const cleared = after.documentFamily === null && typeof before.documentFamily === 'string';
  if (!cleared && familyOf(before) === familyOf(after)) return undefined;
  if ((before.familySource ?? null) !== (after.familySource ?? null)) return undefined;
  const pick = { documentId: after.id, family: familyOf(after) };
  const note = pick.family === 'UNKNOWN' ? noteOf(after) : undefined;
  return note === undefined ? pick : { ...pick, note };
};

const updatedRows = (answer: unknown): number => {
  const rows = typeof answer === 'object' && answer !== null ? (answer as { updateExtractedDocuments?: unknown }).updateExtractedDocuments : undefined;
  return Array.isArray(rows) ? rows.length : 0;
};

// Only while the picked family is still set: a later change sends its own event.
const pickWrite = (pick: PersonPick) => {
  // a pick clears the sentence
  if (pick.family !== 'UNKNOWN') {
    return {
      filter: { and: [{ id: { eq: pick.documentId } }, { documentFamily: { in: [pick.family] } }] },
      data: { familySource: 'PERSON', familyNote: null },
    };
  }
  // a reset, to UNKNOWN or to no family ("No Document family"), matches as the sort does and stores
  // UNKNOWN, so the document is in "Documents to sort" again (ruling 145). A held one gets its
  // sentence again; one the rules sorted (no reason) gets none and stays out of the view (N5).
  return {
    filter: { and: [{ id: { eq: pick.documentId } }, FAMILY_NOT_PICKED] },
    data:
      pick.note === undefined
        ? { documentFamily: 'UNKNOWN', familySource: 'PERSON' }
        : { documentFamily: 'UNKNOWN', familySource: 'PERSON', familyNote: pick.note },
  };
};

export const recordPersonPick = async (client: Client, pick: PersonPick): Promise<boolean> =>
  updatedRows(
    await client.mutation({
      updateExtractedDocuments: {
        __args: pickWrite(pick),
        id: true,
      },
    } as never),
  ) === 1;

type PickedDocumentRecord = {
  id: string;
  documentFamily?: string | null;
  familySource?: string | null;
  familyReason?: string | null;
  familyMixedFromPage?: number | null;
};

export const recordUpdatedPick = async (payload: DatabaseEventPayload<ObjectRecordUpdateEvent<PickedDocumentRecord>>) => {
  const pick = pickFromEvent(payload.properties);
  if (pick === undefined) return 'not_a_pick';
  const client = new CoreApiClient({ runAs: 'application' }) as unknown as Client;
  return (await recordPersonPick(client, pick)) ? 'recorded' : 'changed_since';
};
