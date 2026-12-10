import type { RawRecord } from '../crm.ts';

// #1295 and #1297 demo mode (WEALFLOW_MCP_DEMO=1): what the New client page and the Match page change. Only these
// in-memory lists, in this server process, until it stops. Never the CRM, never a file. The demo find_client
// (demo/crm.ts), the demo client page and lists (ui/demo/client.ts, ui/demo/lists.ts) and the demo Today page read
// them, so a new client or a filed document shows everywhere at once. Nothing here is ever deleted or merged: a client
// made twice is two clients, as in WealFlow.

type Kind = 'person' | 'company';

// Who made the client from the chat, and when (ISO time).
export type Made = { by: string; at: string };
export type CreatedClient = { kind: Kind; record: RawRecord; made: Made };
// Who filed a document, on which client, and when.
export type Filing = { kind: Kind; clientId: string; by: string; at: string };

const created: CreatedClient[] = [];
const filings = new Map<string, Filing>();
// #1370: family ties linked on the demo Family page or from the chat, as WealFlow stores a confirmed tie: `relative` is
// the `person`'s kind (SPOUSE_OR_PARTNER, CHILD, PARENT, OTHER). The family page and the finder's relation words read
// them with the demo family's own ties. Only added, never changed or removed.
export type LinkedTie = { id: string; kind: string; personId: string; relativeId: string; confirmedAt: string; by: string };
const linkedTies: LinkedTie[] = [];

const idOf = (id: string): string => id.trim().toLowerCase();

// A demo id: a fixed tail and a six-digit count, so no long digit run.
export const nextDemoClientId = (): string => `ae${String(created.length + 1).padStart(6, '0')}-c4e0-4d3e-8a00-deadbeefcafe`;

export const recordDemoClient = (client: CreatedClient): void => {
  created.push(structuredClone(client));
};

export const createdClients = (kind: Kind): RawRecord[] => created.filter((client) => client.kind === kind).map((client) => structuredClone(client.record));

export const createdClient = (id: string): CreatedClient | undefined => {
  const found = created.find((client) => idOf(String(client.record.id)) === idOf(id));
  return found === undefined ? undefined : structuredClone(found);
};

export const recordDemoFiling = (documentId: string, filing: Filing): void => {
  filings.set(idOf(documentId), { ...filing, clientId: idOf(filing.clientId) });
};

export const demoFilingOf = (documentId: string): Filing | undefined => {
  const found = filings.get(idOf(documentId));
  return found === undefined ? undefined : { ...found };
};

// The documents filed on one client, by id.
export const demoFiledOn = (clientId: string): string[] => [...filings].filter(([, filing]) => filing.clientId === idOf(clientId)).map(([documentId]) => documentId);

export const recordDemoTie = (tie: Omit<LinkedTie, 'id'>): LinkedTie => {
  const saved = { ...tie, id: `demo-tie-linked-${linkedTies.length + 1}`, personId: idOf(tie.personId), relativeId: idOf(tie.relativeId) };
  linkedTies.push(saved);
  return { ...saved };
};

export const demoLinkedTies = (): LinkedTie[] => linkedTies.map((tie) => ({ ...tie }));

// Tests start each run from the made-up family as it was.
export const resetDemoCreated = (): void => {
  created.length = 0;
  filings.clear();
  linkedTies.length = 0;
};
