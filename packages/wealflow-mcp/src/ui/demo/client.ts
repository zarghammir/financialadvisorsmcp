import { openRowCount, rowFactOf } from '../../../../twenty-apps/wealflow-documents/src/review/open-rows.ts';
import type { RawRecord } from '../../crm.ts';
import { DEMO_COMPANIES, DEMO_PEOPLE } from '../../demo/crm.ts';
import { createdClients, demoFiledOn, demoLinkedTies } from '../../demo/created.ts';
import { demoDetailsFor, withDetails } from '../../demo/edits.ts';
import { demoNotesFor, recordDemoNote } from '../../demo/notes.ts';
import { memoryNameSource, relationOf, type Relative } from '../../finder.ts';
import type { ClientKind, ClientSource } from '../../pages-data/client.ts';
import { demoDecisionFor } from './check.ts';

// #1307 demo mode (WEALFLOW_MCP_DEMO=1): the made-up Chen family from the approved mockup, so anyone can try
// the client page without a CRM. Nothing here is a real person; no run of nine or more digits anywhere.

const id = (tag: string): string => `${tag}-c4e7-4ade-8b0c-deadbeefcafe`;

// The people keep the ids the server's demo CRM gives them (src/demo/crm.ts), so a page that opens a client by id
// from find_client or another demo page finds the same person here.
const personId = (firstName: string): string => {
  const found = DEMO_PEOPLE.find((person) => person.displayName === `${firstName} Chen`);
  if (found === undefined) throw new Error(`demo person ${firstName} Chen is missing`);
  return found.id;
};

export const DEMO_IDS = {
  wei: personId('Wei'),
  lin: personId('Lin'),
  amy: personId('Amy'),
  ben: personId('Ben'),
  holdings: DEMO_COMPANIES[0].id,
} as const;

// Email, phone, street address and marital status are for the Edit page (#1309); the phone numbers use the 555 range
// set aside for fiction, the addresses are made up.
const PEOPLE: RawRecord[] = [
  {
    id: DEMO_IDS.wei, name: { firstName: 'Wei', lastName: 'Chen' }, city: 'Burnaby', dateOfBirth: '1979-03-14', maritalStatus: 'Married',
    emails: { primaryEmail: 'wei.chen@example.com' }, phones: { primaryPhoneNumber: '604-555-0142' }, address: { addressStreet1: '48 Cedar Lane' },
  },
  {
    id: DEMO_IDS.lin, name: { firstName: 'Lin', lastName: 'Chen' }, city: 'Burnaby', dateOfBirth: '1981-07-02', maritalStatus: 'Married',
    emails: { primaryEmail: 'lin.chen@example.com' }, phones: { primaryPhoneNumber: '604-555-0187' }, address: { addressStreet1: '48 Cedar Lane' },
  },
  { id: DEMO_IDS.amy, name: { firstName: 'Amy', lastName: 'Chen' }, city: 'Burnaby', dateOfBirth: '2014-05-20', maritalStatus: 'Single', address: { addressStreet1: '48 Cedar Lane' } },
  { id: DEMO_IDS.ben, name: { firstName: 'Ben', lastName: 'Chen' }, city: 'Burnaby', dateOfBirth: '2017-10-09', maritalStatus: 'Single', address: { addressStreet1: '48 Cedar Lane' } },
];

const COMPANIES: RawRecord[] = [
  { id: DEMO_IDS.holdings, name: 'Chen Holdings Ltd', address: { addressStreet1: '900 Harbour Street', addressCity: 'Vancouver', addressState: 'BC' }, taxYearEnd: '2025-12-31' },
];

export type DemoDocument = RawRecord & { owner: string };
// The fields fact() below fills in, named so the facts read as the review rows rowFactOf takes.
type DemoFact = RawRecord & {
  id: string;
  owner: string;
  extractedDocumentId: string;
  fieldName: string;
  extractedValue: string;
  editedValue: string | null;
  status: string;
  holdReason: string | null;
  valueYear: number | null;
  valueYearBasis: string;
  subject: string;
};

export const DEMO_CLIENT_DOCUMENTS: DemoDocument[] = [
  { id: id('d0c00001'), owner: DEMO_IDS.wei, documentFamily: 'T1', year: 2025, status: 'READY', pagesReadAt: '2026-12-06T18:20:00Z' },
  { id: id('d0c00002'), owner: DEMO_IDS.wei, documentFamily: 'NOA', year: 2025, status: 'READY', pagesReadAt: '2026-12-07T17:05:00Z' },
  { id: id('d0c00003'), owner: DEMO_IDS.wei, documentFamily: 'T1', year: 2024, status: 'READY', pagesReadAt: '2026-11-18T19:40:00Z' },
  { id: id('d0c00004'), owner: DEMO_IDS.lin, documentFamily: 'T1', year: 2025, status: 'READY', pagesReadAt: '2026-12-06T18:25:00Z' },
  { id: id('d0c00005'), owner: DEMO_IDS.lin, documentFamily: 'NOA', year: 2025, status: 'PROCESSING', pagesReadAt: null },
  { id: id('d0c00006'), owner: DEMO_IDS.holdings, documentFamily: 'T2', year: 2025, status: 'READY', pagesReadAt: '2026-12-06T18:30:00Z' },
];

// A notice that was read and is on no client yet (the firm lists and Today show it, ui/demo/lists.ts). The Match page
// (#1297) files it; once filed it shows with its client here too.
export const DEMO_NO_CLIENT_NOA: RawRecord = { id: id('d0c00007'), documentFamily: 'NOA', year: 2024, status: 'READY', pagesReadAt: '2026-12-07T19:10:00Z' };
const DOCUMENTS_ON_NO_CLIENT: readonly RawRecord[] = [DEMO_NO_CLIENT_NOA];

let factNumber = 0;
const fact = (owner: string, document: string, fieldName: string, value: string, status: string, valueYear: number | null, basis = 'DOCUMENT'): DemoFact => {
  factNumber += 1;
  return {
    id: id(`fac${String(factNumber).padStart(5, '0')}`),
    owner,
    extractedDocumentId: id(document),
    fieldName,
    extractedValue: value,
    editedValue: null,
    status,
    holdReason: null,
    valueYear,
    valueYearBasis: basis,
    subject: owner === DEMO_IDS.holdings ? 'COMPANY' : 'HOLDER',
  };
};

const FACTS: DemoFact[] = [
  // Wei: T1 2025 (one line to check), NOA 2025, T1 2024
  fact(DEMO_IDS.wei, 'd0c00001', 't1.line_15000_total_income', '84210.00', 'APPROVED', 2025),
  fact(DEMO_IDS.wei, 'd0c00001', 't1.line_26000_taxable_income', '79640.00', 'PENDING', null),
  fact(DEMO_IDS.wei, 'd0c00001', 't1.line_43500_total_payable', '15880.00', 'APPROVED', 2025),
  fact(DEMO_IDS.wei, 'd0c00001', 't1.line_48500_balance_owing', '1265.00', 'APPROVED', 2025),
  fact(DEMO_IDS.wei, 'd0c00003', 't1.line_15000_total_income', '79950.00', 'APPROVED', 2024),
  fact(DEMO_IDS.wei, 'd0c00003', 't1.line_26000_taxable_income', '75300.00', 'APPROVED', 2024),
  fact(DEMO_IDS.wei, 'd0c00003', 't1.line_43500_total_payable', '14920.00', 'APPROVED', 2024),
  fact(DEMO_IDS.wei, 'd0c00003', 't1.line_48500_balance_owing', '0.00', 'APPROVED', 2024),
  fact(DEMO_IDS.wei, 'd0c00002', 'noa.total_income', '84210.00', 'APPROVED', 2025),
  fact(DEMO_IDS.wei, 'd0c00002', 'noa.net_income', '81640.00', 'APPROVED', 2025),
  fact(DEMO_IDS.wei, 'd0c00002', 'noa.taxable_income', '79640.00', 'APPROVED', 2025),
  // the notice's RRSP limit is for the next year; it shows in the notice's column, marked for 2026
  fact(DEMO_IDS.wei, 'd0c00002', 'noa.rrsp_deduction_limit', '14380.00', 'APPROVED', 2026, 'NEXT_YEAR'),
  // Lin: T1 2025, two lines to check
  fact(DEMO_IDS.lin, 'd0c00004', 't1.line_15000_total_income', '61480.00', 'PENDING', null),
  fact(DEMO_IDS.lin, 'd0c00004', 't1.line_26000_taxable_income', '58060.00', 'PENDING', null),
  fact(DEMO_IDS.lin, 'd0c00004', 't1.line_48400_refund', '420.00', 'APPROVED', 2025),
  // Chen Holdings: T2 2025, one line to check
  fact(DEMO_IDS.holdings, 'd0c00006', 't2_schedule_50.t2_line_300', '142600.00', 'PENDING', null),
  fact(DEMO_IDS.holdings, 'd0c00006', 't2_schedule_50.t2_line_360', '142600.00', 'APPROVED', 2025),
  fact(DEMO_IDS.holdings, 'd0c00006', 't2_schedule_50.t2_line_770', '17112.00', 'APPROVED', 2025),
];

const strip = ({ owner: _owner, ...record }: RawRecord & { owner: string }): RawRecord => record;

const ownedBy = <T extends RawRecord & { owner: string }>(records: readonly T[], owner: string): RawRecord[] => {
  return records.filter((record) => record.owner === owner).map(strip);
};

// #1309: the details changed on the demo Edit page, laid over the made-up records.
const personNow = (record: RawRecord): RawRecord => withDetails('person', record, demoDetailsFor(String(record.id)));
const companyNow = (record: RawRecord): RawRecord => withDetails('company', record, demoDetailsFor(String(record.id)));
// #1295: with the clients made on the demo New client page after them.
const everyPerson = (): RawRecord[] => [...PEOPLE, ...createdClients('person')];
const everyCompany = (): RawRecord[] => [...COMPANIES, ...createdClients('company')];
// #1326: the made-up people and companies as they are now (with any Edit saved), for the lists in chat.
export const demoPersonRecords = (): RawRecord[] => everyPerson().map(personNow);
export const demoCompanyRecords = (): RawRecord[] => everyCompany().map(companyNow);

// #1297: a document filed on the demo Match page is its client's from then on.
const filedOn = (owner: string): RawRecord[] => {
  const filed = new Set(demoFiledOn(owner));
  return DOCUMENTS_ON_NO_CLIENT.filter((document) => filed.has(String(document.id))).map((document) => structuredClone(document));
};

// What Check values' Approve and Fix, and the Edit page's value fixes, changed in the demo (ui/demo/check.ts).
const decided = <T extends RawRecord>(fact: T): T => {
  const decision = demoDecisionFor(String(fact.id));
  return decision === undefined ? fact : { ...fact, status: decision.status, editedValue: decision.editedValue };
};

// The demo family's confirmed ties (the family page's, ui/demo/family.ts): Wei and Lin are spouses, Amy and Ben their
// children.
export const DEMO_TIES: ReadonlyArray<{ id: string; kind: string; personId: string; relativeId: string; confirmedAt: string }> = [
  { id: 'demo-tie-a', kind: 'SPOUSE_OR_PARTNER', personId: DEMO_IDS.wei, relativeId: DEMO_IDS.lin, confirmedAt: '2026-11-02T10:00:00Z' },
  { id: 'demo-tie-b', kind: 'CHILD', personId: DEMO_IDS.wei, relativeId: DEMO_IDS.amy, confirmedAt: '2026-11-02T10:01:00Z' },
  { id: 'demo-tie-c', kind: 'CHILD', personId: DEMO_IDS.wei, relativeId: DEMO_IDS.ben, confirmedAt: '2026-11-02T10:02:00Z' },
];

// #1366: a demo person's family through those ties, as the CRM's ties would answer (src/crm.ts restNameSource).
export const demoRelatives = async (personId: string): Promise<Relative[]> => {
  const id = personId.toLowerCase();
  const people = demoPersonRecords();
  // #1370: with the ties linked on the Family page or from the chat
  return [...DEMO_TIES, ...demoLinkedTies()].flatMap((tie) => {
    const one = relationOf(tie.kind, tie.personId, tie.relativeId, id);
    const record = one === null ? undefined : people.find((person) => String(person.id) === one.id);
    return one === null || record === undefined ? [] : [{ relation: one.relation, record }];
  });
};

export const DEMO_CLIENT_SOURCE: ClientSource = {
  // names as the CRM's ilike would answer them (src/finder.ts), after any demo edit
  ...memoryNameSource(demoPersonRecords, demoCompanyRecords, demoRelatives),
  person: async (personId) => {
    const found = everyPerson().find((person) => person.id === personId);
    return found === undefined ? undefined : personNow(found);
  },
  company: async (companyId) => {
    const found = everyCompany().find((company) => company.id === companyId);
    return found === undefined ? undefined : companyNow(found);
  },
  documents: async (_kind: ClientKind, owner) => [...ownedBy(DEMO_CLIENT_DOCUMENTS, owner), ...filedOn(owner)],
  facts: async (_kind: ClientKind, owner) => ownedBy(FACTS.map(decided), owner),
  // the lines to check as Check answers counts them: one row per line on each READY document (open-rows.ts)
  waitingCount: async (_kind: ClientKind, owner) => ({
    lines: DEMO_CLIENT_DOCUMENTS
      .filter((document) => document.owner === owner && document.status === 'READY')
      .reduce((sum, document) => sum + openRowCount(FACTS.filter((record) => record.extractedDocumentId === document.id).map(decided).map(rowFactOf)), 0),
  }),  // #1371: the demo notes (demo/notes.ts); Save note adds to them, dated now
  notes: async (_kind: ClientKind, owner) => ({ records: demoNotesFor(owner), total: demoNotesFor(owner).length }),
  addNote: async (_kind: ClientKind, owner, text) => {
    recordDemoNote(owner, text, new Date());
  },
};

// #1325: one client's documents by status and lines to check, as the client page counts them now: after any Check
// values or Edit save in this server process. find_client, document_status, what_needs_me and Today read these, so
// every count in the demo agrees with the client page.
export const demoClientCounts = async (kind: ClientKind, owner: string): Promise<{ documentsByStatus: Record<string, number>; factsWaiting: number }> => {
  const documentsByStatus: Record<string, number> = {};
  for (const document of await DEMO_CLIENT_SOURCE.documents(kind, owner)) {
    const status = String(document.status);
    documentsByStatus[status] = (documentsByStatus[status] ?? 0) + 1;
  }
  return { documentsByStatus, factsWaiting: (await DEMO_CLIENT_SOURCE.waitingCount(kind, owner)).lines };
};

// The whole demo firm's lines to check: every client's, as Check answers counts them.
export const demoLinesToCheck = async (): Promise<number> => {
  const clients: Array<[ClientKind, string]> = [
    ...demoPersonRecords().map((record): [ClientKind, string] => ['person', String(record.id)]),
    ...demoCompanyRecords().map((record): [ClientKind, string] => ['company', String(record.id)]),
  ];
  const counts = await Promise.all(clients.map(([kind, owner]) => DEMO_CLIENT_SOURCE.waitingCount(kind, owner)));
  return counts.reduce((sum, count) => sum + count.lines, 0);
};
