import { NO_SCHEMA_SENTENCE } from '../extract/no-schema-family.ts';
import { errorClass, PAGE_STORE_SENTENCES } from '../pages/store-pages.ts';
import { type GateLogger } from '../sin-gate/gate.ts';

// One tick handles at most this many, read and values runs together, so a backlog costs a bounded
// share of the app's request budget.
export const UNSTICK_BATCH_SIZE = 25;

// A dropped trigger's documents are tried in turn until one run starts: the others were taken by a run.
export const DROPPED_CANDIDATES = 5;

export const VALUES_RUN_STOPPED = 'Reading this document’s values stopped before it finished. Upload it again.';

export type UnstickDocumentsDependencies = {
  listStale: (first: number) => Promise<string[]>;
  takeStaleClaim: (documentId: string) => Promise<boolean>;
  updateDocument: (documentId: string, fields: { status: 'FAILED'; failureReason: string }) => Promise<void>;
  // paused, and nothing went on with it for LOST_PAUSE_MS (#788)
  listLostPauses: (first: number) => Promise<string[]>;
  // one update that fails it only while it is still paused that long: true for the one that moved it
  failLostPause: (documentId: string, failureReason: string) => Promise<boolean>;
  listStaleExtractions: (first: number) => Promise<string[]>;
  // one update that fails it only while its values claim is still stale: true for the one that moved it
  failStaleExtraction: (documentId: string, failureReason: string) => Promise<boolean>;
  // read, of a family with no schema, no values run (#643 item 1): the event's own write can be missed
  listNoSchemaDocuments: (first: number) => Promise<string[]>;
  failNoSchemaDocument: (documentId: string, failureReason: string) => Promise<boolean>;
  // read, a family with a schema, no values run, past the grace (#746): its trigger job was dropped
  listDroppedValues: (first: number) => Promise<string[]>;
  // the values run itself, from its own claim: 'not_claimed' when another run took the document first
  startValues: (documentId: string) => Promise<string>;
  // no model: a run would only claim and let go each tick, so these documents wait for one
  valuesModelSet: () => boolean;
  // sorted-at set but nothing written, past the stale age (#943): its sort was stopped part-way
  listStoppedSorts: (first: number) => Promise<string[]>;
  // one update that writes the sort's own held note only while it is still so: true for the one that wrote
  holdStoppedSort: (documentId: string) => Promise<boolean>;
  // read, never sorted, no family picked, no run, past the grace (#749): its sort trigger was dropped
  listDroppedSorts: (first: number) => Promise<string[]>;
  // the sort itself, from its own claim: 'not_claimed' when another run took the document first
  startSort: (documentId: string) => Promise<string>;
  logger?: GateLogger;
};

export type UnstickSummary = {
  found: number;
  failed: number;
  skipped: number;
  pausedFound: number;
  pausedFailed: number;
  pausedSkipped: number;
  valuesFound: number;
  valuesFailed: number;
  valuesSkipped: number;
  noSchemaFound: number;
  noSchemaFailed: number;
  noSchemaSkipped: number;
  stoppedSortFound: number;
  stoppedSortHeld: number;
  stoppedSortSkipped: number;
  droppedFound: number;
  droppedStarted: number;
  droppedSkipped: number;
  sortFound: number;
  sortStarted: number;
  sortSkipped: number;
  errors: string[];
};

// A document whose run was killed stays PROCESSING until someone uploads it again (#571). The sweep
// fails it the way a later read run would: take the stale claim first, so of a sweep and a read run
// only one acts, then say "upload it again". It never reads, so nothing is charged twice.
export const unstickDocuments = async (dependencies: UnstickDocumentsDependencies): Promise<UnstickSummary> => {
  const logger = dependencies.logger ?? console;
  const documentIds = await dependencies.listStale(UNSTICK_BATCH_SIZE);
  const summary: UnstickSummary = {
    found: documentIds.length,
    failed: 0,
    skipped: 0,
    pausedFound: 0,
    pausedFailed: 0,
    pausedSkipped: 0,
    valuesFound: 0,
    valuesFailed: 0,
    valuesSkipped: 0,
    noSchemaFound: 0,
    noSchemaFailed: 0,
    noSchemaSkipped: 0,
    stoppedSortFound: 0,
    stoppedSortHeld: 0,
    stoppedSortSkipped: 0,
    droppedFound: 0,
    droppedStarted: 0,
    droppedSkipped: 0,
    sortFound: 0,
    sortStarted: 0,
    sortSkipped: 0,
    errors: [],
  };
  for (const documentId of documentIds) {
    try {
      if (!(await dependencies.takeStaleClaim(documentId))) {
        summary.skipped += 1;
        continue;
      }
      await dependencies.updateDocument(documentId, { status: 'FAILED', failureReason: PAGE_STORE_SENTENCES.run_stopped });
      summary.failed += 1;
    } catch (error) {
      summary.errors.push(errorClass(error));
    }
  }
  // A values run killed at 300 s leaves its claim set (#643): failed the same way, in one update.
  // Never run again: its model send may have been billed, and its spend entry stays reserved (#694 (a)).
  // A paused reading nothing went on with (#788): its event was lost and no sweep took it. Failed the
  // same way, in one update, so it never stays "reading" for good; a run that takes it first wins.
  const pausedRoom = UNSTICK_BATCH_SIZE - documentIds.length;
  const pausedIds = pausedRoom > 0 ? await dependencies.listLostPauses(pausedRoom) : [];
  summary.pausedFound = pausedIds.length;
  for (const documentId of pausedIds) {
    try {
      if (await dependencies.failLostPause(documentId, PAGE_STORE_SENTENCES.run_stopped)) summary.pausedFailed += 1;
      else summary.pausedSkipped += 1;
    } catch (error) {
      summary.errors.push(errorClass(error));
    }
  }
  const room = pausedRoom - pausedIds.length;
  const valueIds = room > 0 ? await dependencies.listStaleExtractions(room) : [];
  summary.valuesFound = valueIds.length;
  for (const documentId of valueIds) {
    try {
      if (await dependencies.failStaleExtraction(documentId, VALUES_RUN_STOPPED)) summary.valuesFailed += 1;
      else summary.valuesSkipped += 1;
    } catch (error) {
      summary.errors.push(errorClass(error));
    }
  }
  // A family with no schema that the extract trigger did not fail, so it can never stay "reading"
  // (#643 item 1). No claim and no age: no run takes such a document, and the update checks again.
  const noSchemaRoom = room - valueIds.length;
  const noSchemaIds = noSchemaRoom > 0 ? await dependencies.listNoSchemaDocuments(noSchemaRoom) : [];
  summary.noSchemaFound = noSchemaIds.length;
  for (const documentId of noSchemaIds) {
    try {
      if (await dependencies.failNoSchemaDocument(documentId, NO_SCHEMA_SENTENCE)) summary.noSchemaFailed += 1;
      else summary.noSchemaSkipped += 1;
    } catch (error) {
      summary.errors.push(errorClass(error));
    }
  }
  // A sort stopped between its claim and its write leaves a read document sorted-at set, UNKNOWN,
  // with no note, for good (#943). It gets the note the sort writes on an error, in one update, so a
  // person picks its family. Before the passes that start a run: this one only writes a sentence.
  const stoppedRoom = noSchemaRoom - noSchemaIds.length;
  const stoppedIds = stoppedRoom > 0 ? await dependencies.listStoppedSorts(stoppedRoom) : [];
  summary.stoppedSortFound = stoppedIds.length;
  for (const documentId of stoppedIds) {
    try {
      if (await dependencies.holdStoppedSort(documentId)) summary.stoppedSortHeld += 1;
      else summary.stoppedSortSkipped += 1;
    } catch (error) {
      summary.errors.push(errorClass(error));
    }
  }
  // A dropped sort trigger leaves a read document UNKNOWN with no note (#749). The rules cost nothing,
  // so the sweep sorts it, one a tick, through the trigger's own claim; before the values pass, whose
  // send deadline runs from the tick's start. An error moves on: one document never blocks the rest.
  const sortRoom = stoppedRoom - stoppedIds.length;
  const sortIds = sortRoom > 0 ? await dependencies.listDroppedSorts(Math.min(sortRoom, DROPPED_CANDIDATES)) : [];
  summary.sortFound = sortIds.length;
  for (const documentId of sortIds) {
    try {
      if ((await dependencies.startSort(documentId)) === 'not_claimed') {
        summary.sortSkipped += 1;
        continue;
      }
      summary.sortStarted += 1;
      break;
    } catch (error) {
      summary.errors.push(errorClass(error));
    }
  }
  // A values trigger Twenty dropped over its per-minute job limit leaves a read document unclaimed for
  // good (#746). One run a tick, the oldest read first, through the run's own claim, gate, cap and model
  // check; a run already holding a document, or one that took it first, wins the claim.
  const droppedRoom = sortRoom - sortIds.length;
  if (droppedRoom > 0 && dependencies.valuesModelSet()) {
    const droppedIds = await dependencies.listDroppedValues(Math.min(droppedRoom, DROPPED_CANDIDATES));
    summary.droppedFound = droppedIds.length;
    for (const documentId of droppedIds) {
      try {
        if ((await dependencies.startValues(documentId)) === 'not_claimed') {
          summary.droppedSkipped += 1;
          continue;
        }
        summary.droppedStarted += 1;
      } catch (error) {
        summary.errors.push(errorClass(error));
      }
      break;
    }
  }
  logger.info(JSON.stringify({ event: 'unstick_documents', ...summary }));
  return summary;
};
