import { oneFullStop } from '../full-stop.ts';
import { maskSin } from '../mask.ts';
import { clientName, type ClientKind, type ClientSource } from './client.ts';

// #1345: a client opened by its id as the wrong kind (a company asked for as a person, or the other way round) is not
// "no longer in WealFlow": it says what the client is and what to ask to open it. Only the client's name is said.
// #1357: the words go through the SIN mask here too, not only the server's mask on the way out. A client with no name
// on file is said so, never "Unnamed is a person".
export const NO_LONGER_HERE = 'That client is no longer in WealFlow.';

const OTHER: Record<ClientKind, ClientKind> = { person: 'company', company: 'person' };

// ask: what to ask Claude for that client, like "show" or "edit".
export const notFoundAs = async (source: ClientSource, kind: ClientKind, id: string, ask: string): Promise<string> => {
  const other = OTHER[kind];
  const record = other === 'person' ? await source.person(id) : await source.company(id);
  if (record === undefined) return NO_LONGER_HERE;
  const name = clientName(other, record);
  // the name a client with none gets (clientName's own fallback, read from an empty record)
  if (name === clientName(other, {})) return `This client has no name on file. It is a ${other}, not a ${kind}. To open it, ask Claude to ${ask} it as a ${other}.`;
  return maskSin(oneFullStop(`${name} is a ${other}, not a ${kind}. To open it as a ${other}, ask Claude to ${ask} ${name}.`));
};
