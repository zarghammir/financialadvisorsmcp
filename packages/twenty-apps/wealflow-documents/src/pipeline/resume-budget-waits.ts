import { NO_SCHEMA_FAMILIES } from '../extract/no-schema-family.ts';
import { EXTRACTABLE_FAMILIES } from '../extract/schema-pack.ts';
import { MISTRAL_FLOORS_USD, MISTRAL_LIST_PRICES_USD } from '../sin-gate/destinations.ts';
import { errorClass } from '../pages/store-pages.ts';
import { type GateLogger } from '../sin-gate/gate.ts';

// #635: documents the monthly cap stopped wait as WAITING_FOR_BUDGET. Once the month has room again (a
// new month, a raised cap), the oldest is resumed at the step that stopped: its reading, from the first
// page no run has sent, or its values run, from the stored words. A page is never paid for twice.

// Enough to pass over documents that only go back to a person's pick, which costs nothing.
export const RESUME_CANDIDATES = 10;

export type ResumeStep = 'reading' | 'values';

// The least a resumed step reserves, as the transport counts it (CR-1 N1 on #743): with less room the
// reserve fails, so a reading would run the local reader every tick for nothing until the month ends.
export const LEAST_RESERVE_USD: Readonly<Record<ResumeStep, number>> = Object.freeze({
  reading: Math.max(MISTRAL_FLOORS_USD['/v1/ocr'], MISTRAL_LIST_PRICES_USD.ocrPerPage),
  values: MISTRAL_FLOORS_USD['/v1/chat/completions'],
});
const LEAST_OF_ALL_USD = Math.min(LEAST_RESERVE_USD.reading, LEAST_RESERVE_USD.values);

export type WaitingDocument = { id: string; pagesRead: boolean; family: string | null };

export type ResumeBudgetWaitsDependencies = {
  monthHasRoom: (needUsd: number) => Promise<boolean>;
  // oldest first
  listWaiting: (first: number) => Promise<WaitingDocument[]>;
  // each true only for the one run that took the document from WAITING_FOR_BUDGET
  resumeReading: (documentId: string) => Promise<boolean>;
  resumeValues: (documentId: string) => Promise<boolean>;
  releaseForPick: (documentId: string) => Promise<boolean>;
  // a family with no schema: failed with the sentence the extract trigger gives, never read
  failNoSchema: (documentId: string) => Promise<boolean>;
  logger?: GateLogger;
};

export type ResumeSummary = {
  outcome: 'no_room' | 'none_waiting' | 'resumed' | 'none_taken' | 'error';
  waiting: number;
  resumed: ResumeStep | null;
  releasedForPick: number;
  failedNoSchema: number;
  waitingForRoom: number;
  errors: string[];
};

// Which step stopped: pages read means the values run did, else the reading did (pagesReadAt is
// written only once every page is sent). A values run needs a family it can read.
export const stoppedStep = (document: WaitingDocument): ResumeStep | 'pick' | 'no_schema' => {
  if (NO_SCHEMA_FAMILIES.includes(document.family ?? '')) return 'no_schema';
  if (!document.pagesRead) return 'reading';
  return EXTRACTABLE_FAMILIES.includes(document.family ?? '') ? 'values' : 'pick';
};

// One paid run a tick, the oldest first: a run that meets the cap again waits again, in its place.
export const resumeBudgetWaits = async (dependencies: ResumeBudgetWaitsDependencies): Promise<ResumeSummary> => {
  const logger = dependencies.logger ?? console;
  const summary: ResumeSummary = {
    outcome: 'none_waiting',
    waiting: 0,
    resumed: null,
    releasedForPick: 0,
    failedNoSchema: 0,
    waitingForRoom: 0,
    errors: [],
  };
  // counts and codes only: no document id goes to a log
  const done = (outcome: ResumeSummary['outcome']): ResumeSummary => {
    summary.outcome = outcome;
    logger.info(JSON.stringify({ event: 'resume_budget_waits', ...summary }));
    return summary;
  };
  if (!(await dependencies.monthHasRoom(LEAST_OF_ALL_USD))) return done('no_room');
  const waiting = await dependencies.listWaiting(RESUME_CANDIDATES);
  summary.waiting = waiting.length;
  if (waiting.length === 0) return done('none_waiting');
  for (const document of waiting) {
    const step = stoppedStep(document);
    try {
      if (step === 'pick') {
        if (await dependencies.releaseForPick(document.id)) summary.releasedForPick += 1;
        continue;
      }
      if (step === 'no_schema') {
        if (await dependencies.failNoSchema(document.id)) summary.failedNoSchema += 1;
        continue;
      }
      // asked again only for a step that needs more than the check above
      if (LEAST_RESERVE_USD[step] > LEAST_OF_ALL_USD && !(await dependencies.monthHasRoom(LEAST_RESERVE_USD[step]))) {
        summary.waitingForRoom += 1;
        continue;
      }
      const resume = step === 'reading' ? dependencies.resumeReading : dependencies.resumeValues;
      const taken = await resume(document.id);
      if (taken) {
        summary.resumed = step;
        return done('resumed');
      }
    } catch (error) {
      // the tick ends: a run that took the document and then failed has had its turn
      summary.errors.push(errorClass(error));
      return done('error');
    }
  }
  return done('none_taken');
};
