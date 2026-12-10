import type { RawRecord } from '../../crm.ts';
import { demoFilingOf } from '../../demo/created.ts';
import { DEMO_CLIENT_DOCUMENTS, DEMO_IDS, DEMO_NO_CLIENT_NOA, demoCompanyRecords, demoPersonRecords } from './client.ts';

// #1326 demo mode (WEALFLOW_MCP_DEMO=1): the firm's documents for the chat lists, made up, never a CRM call.
// The Chen family's documents are the client page's own (ui/demo/client.ts), so a list and the client page agree.
// Two more are on no client yet: a notice that was read, and a slip that could not be read.
// No real person; no run of nine or more digits anywhere.

const id = (tag: string): string => `${tag}-c4e7-4ade-8b0c-deadbeefcafe`;

// The demo's own day: "new since yesterday" in demo mode counts from this day, so the made-up dates always show some.
export const DEMO_TODAY = new Date('2026-12-08T20:00:00Z');

// When each document came in. Twenty stamps createdAt at upload; the reading job stamps pagesReadAt once every page is read.
const UPLOADED_AT: Record<string, string> = {
  [id('d0c00001')]: '2026-12-06T17:50:00Z',
  [id('d0c00002')]: '2026-12-07T16:40:00Z',
  [id('d0c00003')]: '2026-11-18T19:10:00Z',
  [id('d0c00004')]: '2026-12-06T17:55:00Z',
  [id('d0c00005')]: '2026-12-08T16:00:00Z',
  [id('d0c00006')]: '2026-12-06T18:00:00Z',
};

const fromClients: RawRecord[] = DEMO_CLIENT_DOCUMENTS.map(({ owner, ...record }) => ({
  ...record,
  createdAt: UPLOADED_AT[String(record.id)] ?? null,
  failureReason: null,
  personId: owner === DEMO_IDS.holdings ? null : owner,
  companyId: owner === DEMO_IDS.holdings ? owner : null,
}));

export const DEMO_FIRM_DOCUMENTS: readonly RawRecord[] = [
  ...fromClients,
  // the notice on no client yet (ui/demo/client.ts); the Match page (#1297) can file it
  { ...DEMO_NO_CLIENT_NOA, createdAt: '2026-12-07T18:50:00Z', failureReason: null, personId: null, companyId: null },
  // the app's own sentence for a document that could not be read (twenty-apps/.../pages/store-pages.ts, unreadable)
  { id: id('d0c00008'), documentFamily: 'TAX_FORM', year: null, status: 'FAILED', pagesReadAt: null, createdAt: '2026-12-08T15:30:00Z', failureReason: 'This document couldn’t be read. Upload it again.', personId: null, companyId: null },
];

// Read each time, so a name saved on the Edit page shows in the lists too.
export const demoListPeople = (): readonly RawRecord[] => demoPersonRecords();
export const demoListCompanies = (): readonly RawRecord[] => demoCompanyRecords();

// #1297: the firm's documents as they are now, with any document filed on the demo Match page on its client.
export const demoFirmDocuments = (): RawRecord[] => DEMO_FIRM_DOCUMENTS.map((record) => {
  const filing = demoFilingOf(String(record.id));
  if (filing === undefined) return record;
  return { ...record, personId: filing.kind === 'person' ? filing.clientId : null, companyId: filing.kind === 'company' ? filing.clientId : null };
});
