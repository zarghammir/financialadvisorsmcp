import { createHash } from 'node:crypto';
import type { WealFlowConfig } from '../config.ts';
import { checkPageKey, issuePageKey } from '../page-key.ts';
import { looksLikeSin } from './check.ts';
import { clientName, clientSourceFor, findOneClient, notesCut, pickMessage, readNotes, NOTE_MAX_LENGTH, type ClientKind, type ClientNote, type ClientSource, type NoteList } from './client.ts';

// #1371 client notes. A note is the CRM's own note record linked to the person or company, so WealFlow shows the same
// notes. Reading: the client page lists them newest first, and client_notes says them in the chat. Saving: only a real
// button the advisor presses. Where the chat app shows pages, the client page opens with the Add note box filled in
// and only its Save note button saves (a page-only tool behind the page key); add_client_note is not offered there
// (CLIENT_PAGE.replacesTools). In a chat app with no pages, add_client_note takes two calls: the first names the
// client and the note and saves nothing; only a second call carrying the first one's signed confirm code, bound to
// that client and that note text for 5 minutes, saves. With the CRM, saving isn't connected yet (#1293).

export const NOTES_NOT_CONNECTED = 'Adding notes from the chat isn\'t connected yet. Nothing was changed.';
export const NOTE_SIN = 'Notes never hold a SIN. Take the number out and try again. Nothing was saved.';
export const NOTE_EMPTY = 'Type the note first. Nothing was saved.';
export const NOTE_ON_PAGE = 'The page shows the Add note box with the note filled in; only the advisor\'s Save note on the page saves it. Nothing was saved yet.';
export const NOTE_CODE_TTL_MS = 5 * 60 * 1000;
export const NOTE_WRONG_CONFIRM = 'That confirm code is not for this client and note, so nothing was saved. Call again without confirm to see what would be saved.';
export const NOTE_CODE_USED = 'That confirm code was already used, so nothing was saved again.';
export const NOTE_NO_PAGE = 'This chat shows no page, so no note was filled in. To add it, call add_client_note with this client and the note; it asks the advisor to confirm first. Nothing was saved.';
export const NOTE_CODE_EXPIRED = 'That confirm code is more than 5 minutes old, so nothing was saved. Call again without confirm to name the note again.';
export const noteTooLong = (length: number): string =>
  `A note holds at most ${NOTE_MAX_LENGTH.toLocaleString('en-US')} characters; this one has ${length.toLocaleString('en-US')}. Nothing was saved.`;

// Text only: line breaks kept, other control characters taken out, ends trimmed. A SIN-shaped number anywhere is refused
// with the one SIN rule Edit and Check values use (check.ts looksLikeSin).
export type NoteChecked = { ok: true; text: string } | { ok: false; message: string };
export const checkNote = (raw: unknown): NoteChecked => {
  const text = (typeof raw === 'string' ? raw : '').replace(/\r\n?/g, '\n').replace(/(?![\n\t])\p{Cc}/gu, '').trim();
  if (text === '') return { ok: false, message: NOTE_EMPTY };
  if (looksLikeSin(text)) return { ok: false, message: NOTE_SIN };
  if (text.length > NOTE_MAX_LENGTH) return { ok: false, message: noteTooLong(text.length) };
  return { ok: true, text };
};

// ---- the page ----

export type NoteSaved = { saved: boolean; message: string; notes?: NoteList };

// Save note on the client page (page only). The client must be one the source knows.
export const saveNoteFromPage = async (source: ClientSource, kind: ClientKind, id: string, raw: unknown): Promise<NoteSaved> => {
  if (source.addNote === undefined) return { saved: false, message: NOTES_NOT_CONNECTED };
  const record = kind === 'person' ? await source.person(id) : await source.company(id);
  if (record === undefined) return { saved: false, message: 'That client is not in WealFlow. Nothing was saved.' };
  const checked = checkNote(raw);
  if (!checked.ok) return { saved: false, message: checked.message };
  await source.addNote(kind, id, checked.text);
  return { saved: true, message: 'Note saved. Demo: only this list changed, nothing in WealFlow.', notes: await readNotes(source, kind, id) };
};

// The opener asked to fill in a note: the text for the Add note box, or why there is none.
export const noteDraft = (source: ClientSource, raw: unknown): { draft?: string; said: string } => {
  if (source.addNote === undefined) return { said: NOTES_NOT_CONNECTED };
  const checked = checkNote(raw);
  return checked.ok ? { draft: checked.text, said: NOTE_ON_PAGE } : { said: checked.message };
};

// ---- the chat ----

const noteWords = (note: ClientNote): string => `${note.date === '' ? 'No date' : note.date}${note.viaChat ? ' (via chat)' : ''}: ${note.text}`;

export type NotesAnswer = { client?: string; notes: Array<{ date: string; viaChat: boolean; text: string }>; total: number; message: string };

// "What notes do we have on Wei": newest first, at most NOTES_SENT.
export const notesInChat = async (config: WealFlowConfig, asked: string, env: Record<string, string | undefined> = process.env): Promise<NotesAnswer> => {
  const source = clientSourceFor(config, env);
  const found = await findOneClient(source, asked);
  if (found.found === 'none') return { notes: [], total: 0, message: found.message };
  if (found.found === 'pick') return { notes: [], total: 0, message: pickMessage(found) };
  const who = clientName(found.kind, found.record);
  const list = await readNotes(source, found.kind, String(found.record.id));
  const notes = list.items.map((note) => ({ date: note.date, viaChat: note.viaChat, text: note.text }));
  if (list.error !== undefined) return { client: who, notes, total: 0, message: `${who}: ${list.error}` };
  if (list.total === 0) return { client: who, notes, total: 0, message: `${who} has no notes yet.` };
  const newest = list.total > notes.length ? ` ${notesCut(notes.length, list.total)}` : '';
  return { client: who, notes, total: list.total, message: `${who} has ${list.total === 1 ? '1 note' : `${list.total} notes`}, newest first.${newest} ${list.items.map(noteWords).join(' | ')}` };
};

export type NoteAsk = { client: string; note: string; confirm?: string };
export type NoteAnswer = { saved: boolean; message: string; confirmNeeded?: boolean; confirm?: string; client?: string; note?: string };

// #1376 review: a confirm code saves once. Codes used in this server's run are kept until they would have expired.
const usedCodes = new Map<string, number>();
const useCode = (code: string, now: number): boolean => {
  for (const [used, until] of usedCodes) if (until <= now) usedCodes.delete(used);
  if (usedCodes.has(code)) return false;
  usedCodes.set(code, now + NOTE_CODE_TTL_MS);
  return true;
};

const noteBinding = (kind: ClientKind, id: string, text: string): string =>
  `wealflow-note:${kind}:${id.toLowerCase()}:${createHash('sha256').update(text).digest('hex')}`;

export const addNoteFromChat = async (
  config: WealFlowConfig,
  ask: NoteAsk,
  secret: Buffer,
  env: Record<string, string | undefined> = process.env,
  now: number = Date.now(),
): Promise<NoteAnswer> => {
  const source = clientSourceFor(config, env);
  if (source.addNote === undefined) return { saved: false, message: NOTES_NOT_CONNECTED };
  const found = await findOneClient(source, ask.client);
  if (found.found === 'none') return { saved: false, message: found.message };
  if (found.found === 'pick') return { saved: false, message: pickMessage(found) };
  const who = clientName(found.kind, found.record);
  const id = String(found.record.id);
  const checked = checkNote(ask.note);
  if (!checked.ok) return { saved: false, message: checked.message };
  const binding = noteBinding(found.kind, id, checked.text);
  const confirm = (ask.confirm ?? '').trim();
  if (confirm === '') {
    return {
      saved: false,
      confirmNeeded: true,
      confirm: issuePageKey(secret, binding, now, { ttlMs: NOTE_CODE_TTL_MS }),
      client: who,
      note: checked.text,
      message: `This would add a note to ${who}: "${checked.text}". Ask the advisor to confirm and wait for their answer. Only after they `
        + 'say yes, call add_client_note again with the same client and note and confirm set to this answer\'s confirm code (it works for 5 '
        + 'minutes). Nothing was saved yet.',
    };
  }
  const check = checkPageKey(secret, confirm, binding, now);
  if (check === 'expired') return { saved: false, message: NOTE_CODE_EXPIRED };
  if (check !== 'ok') return { saved: false, message: NOTE_WRONG_CONFIRM };
  if (!useCode(confirm, now)) return { saved: false, message: NOTE_CODE_USED };
  const saved = await saveNoteFromPage(source, found.kind, id, checked.text);
  if (!saved.saved) return { saved: false, message: saved.message };
  return { saved: true, client: who, note: checked.text, message: `Saved the note on ${who}, dated today, via chat. Demo: only this list changed, nothing in WealFlow.` };
};
