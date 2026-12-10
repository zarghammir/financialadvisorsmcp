// Made-up demo family to try the pages with (WEALFLOW_MCP_DEMO=1): the Chen family from the approved mockup.
// No real person. The data module runs it through the same rules as a real family.
// #1325: the people and the company are the client page's own (ui/demo/client.ts): the same ids, names and birthdays,
// read each time, so a change saved on the Edit page shows on the family page too.
import type { RawRecord } from '../../crm.ts';
import type { FamilyCompanyRecord, FamilyPerson, FamilyTie, ScheduleFact } from '../../pages-data/family.ts';
import { demoLinkedTies } from '../../demo/created.ts';
import { DEMO_IDS, DEMO_TIES, demoCompanyRecords, demoPersonRecords } from './client.ts';

const SCHEDULE_50 = 't2_schedule_50';
const T2_DOCUMENT = 'demo-t2-2025';

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const isRecord = (value: unknown): value is RawRecord => typeof value === 'object' && value !== null && !Array.isArray(value);

const toPerson = (record: RawRecord): FamilyPerson => {
  const name = isRecord(record.name) ? record.name : {};
  return { id: String(record.id), firstName: text(name.firstName), lastName: text(name.lastName), dateOfBirth: text(record.dateOfBirth) || null };
};

const holderRow = (partyIndex: number, name: string, percent: string): ScheduleFact[] => [
  { companyId: DEMO_IDS.holdings, documentId: T2_DOCUMENT, fieldName: `${SCHEDULE_50}.parties.raw_name`, value: name, partyIndex, nameBox: null, held: false, rejected: false },
  { companyId: DEMO_IDS.holdings, documentId: T2_DOCUMENT, fieldName: `${SCHEDULE_50}.parties.share_pct`, value: percent, partyIndex, nameBox: null, held: false, rejected: false },
];

const FAMILY_IDS: readonly string[] = [DEMO_IDS.wei, DEMO_IDS.lin, DEMO_IDS.amy, DEMO_IDS.ben];

export type DemoFamily = { people: FamilyPerson[]; ties: FamilyTie[]; companies: FamilyCompanyRecord[]; facts: ScheduleFact[] };

// #1370: with the ties linked on the Family page or from the chat (demo/created.ts); a client linked in joins the family.
const linkedIds = (): Set<string> => new Set(demoLinkedTies().flatMap((tie) => [tie.personId, tie.relativeId]));

export const demoFamily = (): DemoFamily => ({
  people: demoPersonRecords().filter((record) => FAMILY_IDS.includes(String(record.id)) || linkedIds().has(String(record.id).toLowerCase())).map(toPerson),
  ties: [...DEMO_TIES, ...demoLinkedTies()].map(({ id, kind, personId, relativeId, confirmedAt }) => ({ id, kind, personId, relativeId, confirmedAt })),
  companies: demoCompanyRecords().filter((record) => String(record.id) === DEMO_IDS.holdings).map((record) => ({ id: String(record.id), name: text(record.name) })),
  facts: [
    { companyId: DEMO_IDS.holdings, documentId: T2_DOCUMENT, fieldName: `${SCHEDULE_50}.tax_year_end`, value: '2025-12-31', partyIndex: null, nameBox: null, held: false, rejected: false },
    ...holderRow(0, 'WEI CHEN', '60'),
    ...holderRow(1, 'LIN CHEN', '40'),
  ],
});

// Everyone in the demo firm, for the owner-name check (in WealFlow it reads the whole CRM).
export const demoDirectory = (): { people: FamilyPerson[]; companies: FamilyCompanyRecord[] } => ({
  people: demoPersonRecords().map(toPerson),
  companies: demoCompanyRecords().map((record) => ({ id: String(record.id), name: text(record.name) })),
});
