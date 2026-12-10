import type { RawRecord } from '../crm.ts';

// #1309 demo mode (WEALFLOW_MCP_DEMO=1): what Save changes on the Edit page changes. Only these in-memory lists, in
// this server process, until it stops. Never the CRM, never a file. The demo find_client (demo/crm.ts) and the demo
// client page (ui/demo/client.ts) lay these over the made-up Chen family, so a rename shows in both at once.
// A changed value (a T1, NOA or T2 line) is kept with Check values' own demo list (ui/demo/check.ts); only its stamp
// is kept here.

export type DetailKey = 'firstName' | 'lastName' | 'companyName' | 'dateOfBirth' | 'taxYearEnd' | 'maritalStatus' | 'email' | 'phone' | 'address' | 'city' | 'province';
type Kind = 'person' | 'company';

// Who saved a change from the chat, when (ISO time) and what it read before.
export type Stamp = { by: string; at: string; was: string };

// The demo has no signed-in advisor; the CRM path stamps the person the API key belongs to (#1293).
export const DEMO_ADVISOR = 'Demo advisor';

// Where each detail sits on a record, in the CRM's REST shapes. A person's street address and marital status are
// demo only: the CRM has no field for them yet (#1293).
export const DETAIL_PATHS: Record<Kind, Partial<Record<DetailKey, readonly string[]>>> = {
  person: {
    firstName: ['name', 'firstName'],
    lastName: ['name', 'lastName'],
    dateOfBirth: ['dateOfBirth'],
    maritalStatus: ['maritalStatus'],
    email: ['emails', 'primaryEmail'],
    phone: ['phones', 'primaryPhoneNumber'],
    address: ['address', 'addressStreet1'],
    city: ['city'],
  },
  company: {
    companyName: ['name'],
    taxYearEnd: ['taxYearEnd'],
    address: ['address', 'addressStreet1'],
    city: ['address', 'addressCity'],
    province: ['address', 'addressState'],
  },
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export const detailAt = (record: RawRecord, path: readonly string[]): string => {
  const value = path.reduce<unknown>((inside, part) => (isRecord(inside) ? inside[part] : undefined), record);
  return typeof value === 'string' ? value.trim() : '';
};

// A copy of the record with the changed details in place.
export const withDetails = (kind: Kind, record: RawRecord, values: Readonly<Partial<Record<DetailKey, string>>>): RawRecord => {
  const copy = structuredClone(record) as Record<string, unknown>;
  for (const [key, value] of Object.entries(values)) {
    const path = DETAIL_PATHS[kind][key as DetailKey];
    if (path === undefined || value === undefined) continue;
    let inside = copy;
    for (const part of path.slice(0, -1)) {
      if (!isRecord(inside[part])) inside[part] = {};
      inside = inside[part] as Record<string, unknown>;
    }
    inside[path[path.length - 1]] = value;
  }
  return copy;
};

const details = new Map<string, Partial<Record<DetailKey, string>>>();
const stamps = new Map<string, Stamp>();

const idOf = (id: string): string => id.trim().toLowerCase();

export const demoDetailsFor = (id: string): Partial<Record<DetailKey, string>> => ({ ...(details.get(idOf(id)) ?? {}) });

export const recordDemoDetail = (id: string, key: DetailKey, value: string, stamp: Stamp): void => {
  details.set(idOf(id), { ...(details.get(idOf(id)) ?? {}), [key]: value });
  stamps.set(`${idOf(id)}:${key}`, { ...stamp });
};

export const demoDetailStamp = (id: string, key: DetailKey): Stamp | undefined => stamps.get(`${idOf(id)}:${key}`);

export const recordDemoValueStamp = (factId: string, stamp: Stamp): void => {
  stamps.set(`fact:${idOf(factId)}`, { ...stamp });
};

export const demoValueStamp = (factId: string): Stamp | undefined => stamps.get(`fact:${idOf(factId)}`);

// Tests start each run from the made-up family as it was.
export const resetDemoEdits = (): void => {
  details.clear();
  stamps.clear();
};
