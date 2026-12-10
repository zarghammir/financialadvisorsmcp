import type { SinFingerprint } from '../../../../twenty-apps/wealflow-documents/src/sin-fingerprint/sin-fingerprint.ts';
import type { RawRecord } from '../../crm.ts';
import type { DocumentIdentity, MatchSource } from '../../pages-data/match.ts';
import { DEMO_CLIENT_SOURCE, DEMO_IDS, DEMO_NO_CLIENT_NOA, demoCompanyRecords, demoPersonRecords } from './client.ts';
import { demoFirmDocuments } from './lists.ts';

// #1297 demo mode (WEALFLOW_MCP_DEMO=1): what the made-up documents say about who they are for, for the Match page.
// The notice on no client (d0c00007) reads Wei Chen, born 1979-03-14, with a SIN whose made-up fingerprint is the one
// on Wei's record: a strict signed-ID match, so the demo files it on Wei Chen. The fingerprints are letters only (the
// reader's shape, [a-p]), made up, and never leave this file: neither the page nor the model gets them.

const fingerprint = (word: string): SinFingerprint => ({ keyId: 'demofake', hash: word.repeat(64 / word.length) });

const FINGERPRINTS = new Map<string, SinFingerprint>([
  [DEMO_IDS.wei, fingerprint('fake')],
  [DEMO_IDS.lin, fingerprint('lind')],
]);

const IDENTITIES = new Map<string, DocumentIdentity>([
  [String(DEMO_NO_CLIENT_NOA.id), { kind: 'person', person: { firstName: 'Wei', lastName: 'Chen', dateOfBirth: '1979-03-14', sinFingerprint: fingerprint('fake') } }],
]);

const textOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const nameOf = (record: RawRecord): Record<string, unknown> => (typeof record.name === 'object' && record.name !== null ? record.name as Record<string, unknown> : {});
const emailOf = (record: RawRecord): string | null => {
  const emails = typeof record.emails === 'object' && record.emails !== null ? record.emails as Record<string, unknown> : {};
  return textOf(emails.primaryEmail) || null;
};

export const DEMO_MATCH_SOURCE: MatchSource = {
  documents: async () => demoFirmDocuments(),
  identity: (documentId) => IDENTITIES.get(documentId.toLowerCase()),
  people: async () => ({ complete: true, records: demoPersonRecords().map((record) => {
    const id = textOf(record.id);
    const sinFingerprint = FINGERPRINTS.get(id);
    return {
      id,
      firstName: textOf(nameOf(record).firstName),
      lastName: textOf(nameOf(record).lastName),
      ...(sinFingerprint === undefined ? {} : { sinFingerprint }),
      dateOfBirth: textOf(record.dateOfBirth) || null,
      primaryEmail: emailOf(record),
    };
  }) }),
  companies: async () => ({ complete: true, records: demoCompanyRecords().map((record) => ({ id: textOf(record.id), name: textOf(record.name) || null, businessNumber: null })) }),
  clients: DEMO_CLIENT_SOURCE,
};
