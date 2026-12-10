import type { CrmOverview, RawRecord } from '../../crm.ts';
import { clientName, documentLabel, yearOf } from '../../pages-data/client.ts';
import { BEING_READ_STATUSES, PREVIEW_SIZE, type TodayData } from '../../pages-data/today.ts';
import { demoCompanyRecords, demoLinesToCheck, demoPersonRecords } from './client.ts';
import { demoFirmDocuments } from './lists.ts';

// Made-up data to try the pages with (WEALFLOW_MCP_DEMO=1): the Chen family from the approved mockup.
// No real person, no long digit run. Same shape as the CRM answer.
// #1325: counted each time from the demo firm's documents as they are now (ui/demo/lists.ts, the ones the chat lists
// show, with any document filed on the demo Match page on its client) and the
// client pages' own lines to check, so Today, what_needs_me, find_client and the client pages always agree, also after
// a Check values or Edit save.

const textOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const time = (value: unknown): number => {
  const parsed = Date.parse(textOf(value));
  return Number.isNaN(parsed) ? 0 : parsed;
};

const withStatus = (...statuses: readonly string[]): RawRecord[] => demoFirmDocuments().filter((document) => statuses.includes(String(document.status)));
const onNoClient = (document: RawRecord): boolean => document.personId === null && document.companyId === null;
// Newest read first, as the CRM preview orders them (pagesReadAt).
const newestRead = (documents: readonly RawRecord[]): RawRecord[] => [...documents].sort((left, right) => time(right.pagesReadAt) - time(left.pagesReadAt));

// The client's name as it reads now (after any Edit save), for the "Wei Chen T1 2025" previews.
const ownerName = (document: RawRecord): string | undefined => {
  const personId = textOf(document.personId);
  const companyId = textOf(document.companyId);
  const person = personId === '' ? undefined : demoPersonRecords().find((record) => String(record.id) === personId);
  if (person !== undefined) return clientName('person', person);
  const company = companyId === '' ? undefined : demoCompanyRecords().find((record) => String(record.id) === companyId);
  return company === undefined ? undefined : clientName('company', company);
};
const titleOf = (document: RawRecord): string => documentLabel(String(document.documentFamily), yearOf(document.year));

// what_needs_me in demo mode: the same two counts as Today's first two rows.
export const demoOverview = async (): Promise<CrmOverview> => {
  const documentsReadyForCheck = withStatus('READY').length;
  const factsWaiting = await demoLinesToCheck();
  return {
    documentsReadyForCheck,
    factsWaiting,
    news: `${documentsReadyForCheck} ${documentsReadyForCheck === 1 ? 'document' : 'documents'} read, ${factsWaiting} ${factsWaiting === 1 ? 'line' : 'lines'} to check`,
  };
};

export const demoToday = async (): Promise<TodayData> => {
  const read = withStatus('READY');
  const unmatched = newestRead(read.filter(onNoClient));
  const overview = await demoOverview();
  return {
    documentsRead: overview.documentsReadyForCheck,
    linesToCheck: overview.factsWaiting,
    documentsUnmatched: unmatched.length,
    beingRead: withStatus(...BEING_READ_STATUSES).length,
    failed: withStatus('FAILED').length,
    latestRead: newestRead(read).slice(0, PREVIEW_SIZE).map((document) => {
      const who = ownerName(document);
      return who === undefined ? titleOf(document) : `${who} ${titleOf(document)}`;
    }),
    unmatched: unmatched.slice(0, PREVIEW_SIZE).map(titleOf),
  };
};
