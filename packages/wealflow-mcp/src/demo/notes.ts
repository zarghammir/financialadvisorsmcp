import type { RawRecord } from '../crm.ts';

// #1371 demo mode (WEALFLOW_MCP_DEMO=1): the made-up Chen family's notes, and the ones Save note adds. Only this
// in-memory list, in this server process, until it stops. Never the CRM, never a file. Each note has the shape of the
// CRM's own note record (a title, a body and when it was made) as the client page reads it, kept by its client's id,
// the way a note target links a note to a person or a company.

// The title a note saved from the chat carries, so WealFlow and the page can say "via chat".
export const NOTE_TITLE_VIA_CHAT = 'Note via chat';

type DemoNote = { clientId: string; record: RawRecord };

const SEEDED: readonly DemoNote[] = [
  {
    clientId: 'cee00001-c4e0-4d3e-8a00-deadbeefcafe',
    record: { id: 'a0e00001-c4e0-4d3e-8a00-deadbeefcafe', title: 'Phone call', bodyV2: { markdown: 'Asked how much RRSP room is left for next year.' }, createdAt: '2026-11-18T17:30:00.000Z' },
  },
];

const added: DemoNote[] = [];

const idOf = (id: string): string => id.trim().toLowerCase();

// A demo id: a fixed tail and a six-digit count, so no long digit run.
const nextNoteId = (): string => `ab${String(added.length + 1).padStart(6, '0')}-c4e0-4d3e-8a00-deadbeefcafe`;

export const demoNotesFor = (clientId: string): RawRecord[] => [...SEEDED, ...added]
  .filter((note) => note.clientId === idOf(clientId))
  .map((note) => structuredClone(note.record));

export const recordDemoNote = (clientId: string, text: string, at: Date): RawRecord => {
  const record: RawRecord = { id: nextNoteId(), title: NOTE_TITLE_VIA_CHAT, bodyV2: { markdown: text }, createdAt: at.toISOString() };
  added.push({ clientId: idOf(clientId), record });
  return structuredClone(record);
};

// Tests start each run from the made-up family as it was.
export const resetDemoNotes = (): void => {
  added.length = 0;
};
