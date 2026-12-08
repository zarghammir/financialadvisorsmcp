import { asRecord, type Client, nodesOf, textOrNull } from '../company/twenty-company-dependencies.ts';
import { UUID } from '../review/review-decision.ts';
import { type AttachAndOwnersOutcome, type AttachEngineDependencies, attachOutcomeCode, runAttachAndOwners, UNLINKED_BY_HAND } from './attach-engine.ts';
import { AUTO_ATTACH_FAMILIES } from './attach-settings.ts';
import { type ShareholderOutcome } from './shareholder-people.ts';

// #1152: the automatic attach again, for documents already READY, through the same engine as a
// reading's end. A dry run (the default) answers what each would do and writes nothing; a real run
// takes only a list of documents named one by one. README, "One profile per person".

export const RECHECK_ATTACH_ROUTE_PATH = '/recheck-attach';
export const MAX_RECHECK_DOCUMENTS = 50;

export type RecheckRow = {
  documentId: string;
  family: string | null;
  // the code the document keeps (attachOutcome): the engine's own words, never a value read
  outcome: string;
  recordId?: string;
  shareholders?: ShareholderOutcome;
  // a dry run's writes that would have been sent, by kind
  wouldWrite?: string[];
};

export type RecheckResponse =
  // next: the cursor for the page after this one, when there is one
  | { ok: true; dryRun: boolean; rows: RecheckRow[]; more: boolean; next?: string }
  | { ok: false; code: 'no_member' | 'bad_request' | 'list_needed' | 'not_allowed' | 'read_failed' };

export type RecheckDependencies = {
  callerMayRecheck: () => Promise<boolean>;
  // READY documents of a family the step runs for, with no person, that the caller can see
  // named ids are listed as they are; without them, a page from the cursor, less those taken off a client by hand
  listDocumentsAsCaller: (
    request: { documentIds: readonly string[] } | { after: string | undefined },
    first: number,
  ) => Promise<{ documents: RecheckDocument[]; next: string | null }>;
  engineFor: (dryRun: boolean) => { dependencies: AttachEngineDependencies; writes: string[] };
};

export type RecheckDocument = { id: string; family: string | null; onCompany: boolean };

type RecheckBody = { dryRun: boolean; documentIds?: string[]; after?: string };

const CURSOR_SHAPE = /^[A-Za-z0-9+/=_-]{1,512}$/;

const parseBody = (body: unknown): RecheckBody | 'bad_request' | 'list_needed' => {
  const fields = asRecord(typeof body === 'string' ? safeJson(body) : body);
  const dryRun = fields.dryRun ?? true;
  if (typeof dryRun !== 'boolean') return 'bad_request';
  const ids = fields.documentIds;
  const after = fields.after;
  if (after !== undefined && (ids !== undefined || typeof after !== 'string' || !CURSOR_SHAPE.test(after))) return 'bad_request';
  if (ids === undefined) return dryRun ? { dryRun, ...(after !== undefined ? { after } : {}) } : 'list_needed';
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_RECHECK_DOCUMENTS) return 'bad_request';
  if (!ids.every((id) => typeof id === 'string' && UUID.test(id)) || new Set(ids).size !== ids.length) return 'bad_request';
  return { dryRun, documentIds: ids as string[] };
};

const safeJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const ROUTE = 'recheck_attach';

export const handleRecheckAttachRequest = async ({
  body,
  actorId,
  dependencies,
}: {
  body: unknown;
  actorId: string | null;
  dependencies: RecheckDependencies;
}): Promise<RecheckResponse> => {
  const refuse = (code: Extract<RecheckResponse, { ok: false }>['code']): RecheckResponse => {
    console.log(`${ROUTE} refused ${code}`);
    return { ok: false, code };
  };
  if (actorId === null || actorId === '') return refuse('no_member');
  const parsed = parseBody(body);
  if (typeof parsed === 'string') return refuse(parsed);
  if (!(await dependencies.callerMayRecheck())) return refuse('not_allowed');

  let listed: { documents: RecheckDocument[]; next: string | null };
  try {
    const request = parsed.documentIds !== undefined ? { documentIds: parsed.documentIds } : { after: parsed.after };
    listed = await dependencies.listDocumentsAsCaller(request, MAX_RECHECK_DOCUMENTS);
  } catch (error) {
    console.warn(`${ROUTE}_list_failed ${error instanceof Error ? error.name : 'unknown'}`);
    return refuse('read_failed');
  }
  const rows: RecheckRow[] = [];
  // one at a time, so a run sees what the one before it made
  for (const { id, family, onCompany } of listed.documents.slice(0, MAX_RECHECK_DOCUMENTS)) {
    const { dependencies: engine, writes } = dependencies.engineFor(parsed.dryRun);
    // a T2 already on its company keeps its own attach code; only its owners are read again
    const { shareholders, ...outcome } = onCompany ? await ownersOnly(id, engine) : await runAttachAndOwners(id, engine);
    rows.push({
      documentId: id,
      family,
      outcome: attachOutcomeCode(outcome),
      ...('recordId' in outcome && outcome.recordId !== undefined ? { recordId: outcome.recordId } : {}),
      ...(shareholders !== undefined ? { shareholders } : {}),
      ...(parsed.dryRun ? { wouldWrite: writes } : {}),
    });
  }
  console.log(`${ROUTE} ${parsed.dryRun ? 'dry' : 'run'} documents=${rows.length}`);
  return { ok: true, dryRun: parsed.dryRun, rows, more: listed.next !== null, ...(listed.next !== null ? { next: listed.next } : {}) };
};

const ownersOnly = async (documentId: string, engine: AttachEngineDependencies): Promise<AttachAndOwnersOutcome> => {
  const already: AttachAndOwnersOutcome = { outcome: 'skip', code: 'already_linked' };
  if (engine.shareholderPeople === undefined) return already;
  try {
    return { ...already, shareholders: await engine.shareholderPeople(documentId) };
  } catch {
    return { ...already, shareholders: { outcome: 'skip', code: 'read_failed' } };
  }
};

const idInFilter = (filter: unknown): unknown => {
  const record = asRecord(filter);
  const direct = asRecord(record.id).eq;
  if (direct !== undefined) return direct;
  const [first] = Array.isArray(record.and) ? record.and : [];
  return asRecord(asRecord(first).id).eq;
};

// Reads go through; every write is noted and answered as if it landed, so the engine runs its whole
// path and the answer is what a real run would do, on this list as it stands now.
export const dryRunClient = (application: Client): { client: Client; writes: string[] } => {
  const writes: string[] = [];
  const mutation = async (request: never): Promise<unknown> => {
    const [[key, body]] = Object.entries(asRecord(request));
    const args = asRecord(asRecord(body).__args);
    writes.push(key);
    if (key.startsWith('create')) return { [key]: { id: asRecord(args.data).id } };
    if (key.startsWith('update')) return { [key]: [{ id: idInFilter(args.filter) }] };
    throw new Error('dry_run_unknown_write');
  };
  return { client: { query: (request) => application.query(request), mutation }, writes };
};

// A document the step once put on a client, or whose company an advisor picked, that has none now was
// taken off by hand (the step never unlinks): left out, as is one marked so (UNLINKED_BY_HAND). A T2
// still on its company stays in, so its owners are read again. NULL is spelled out: SQL drops it from NOT IN.
const STEP_LINKED_CODES = ['attached', 'attached_by_name', 'created'];
export const NOT_TAKEN_OFF_BY_HAND = [
  { or: [{ attachOutcome: { is: 'NULL' } }, { not: { attachOutcome: { in: [UNLINKED_BY_HAND] } } }] },
  { or: [{ companyId: { is: 'NOT_NULL' } }, { attachOutcome: { is: 'NULL' } }, { not: { attachOutcome: { in: STEP_LINKED_CODES } } }] },
  { or: [{ companyId: { is: 'NOT_NULL' } }, { companyConfirmedAt: { is: 'NULL' } }] },
];

// export const listRecheckDocumentsWith =
//   (caller: Client): RecheckDependencies['listDocumentsAsCaller'] =>
// #1253: the families come in, so the tests can switch one on. With every family off there is nothing
// to re-check, and no query is sent: an empty "in" list is never handed to Twenty.
export const listRecheckDocumentsWith =
  (caller: Client, families: readonly string[] = AUTO_ATTACH_FAMILIES): RecheckDependencies['listDocumentsAsCaller'] =>
  async (request, first) => {
    if (families.length === 0) return { documents: [], next: null };
    const named = 'documentIds' in request;
    const after = named ? undefined : request.after;
    const answer = await caller.query({
      extractedDocuments: {
        __args: {
          filter: {
            and: [
              { status: { eq: 'READY' } },
              // { documentFamily: { in: [...AUTO_ATTACH_FAMILIES] } },
              { documentFamily: { in: [...families] } },
              { personId: { is: 'NULL' } },
              ...(named ? [{ id: { in: [...request.documentIds] } }] : NOT_TAKEN_OFF_BY_HAND),
            ],
          },
          orderBy: [{ id: 'AscNullsLast' }],
          first,
          ...(after !== undefined ? { after } : {}),
        },
        pageInfo: { hasNextPage: true, endCursor: true },
        edges: { node: { id: true, documentFamily: true, companyId: true } },
      },
    } as never);
    const pageInfo = asRecord(asRecord(asRecord(answer).extractedDocuments).pageInfo);
    const documents = nodesOf(answer, 'extractedDocuments').flatMap((node) =>
      typeof node.id === 'string' ? [{ id: node.id, family: textOrNull(node.documentFamily), onCompany: textOrNull(node.companyId) !== null }] : [],
    );
    const next = !named && pageInfo.hasNextPage === true && typeof pageInfo.endCursor === 'string' ? pageInfo.endCursor : null;
    return { documents, next };
  };
