// #676 evidence probe: for made-up clients, what the "Who is this for?" box says before an attach,
// what the attach then does, and the words shown for each refusal. A fingerprint stands for a SIN.
// Made-up names only; no document, no network. Run: node scripts/probe-attach-box.ts
import { ADVISOR, DOCUMENT_ID, id } from '../src/company/__tests__/company-fakes.ts';
import { attachPromiseWords, FIELD_WORDS, fillValueWords, OUTCOME_WORDS, REFUSAL_WORDS, refusalWords, savedWords } from '../src/person-from-documents/attach-words.ts';
import { handleAttachPreviewRequest, handleConfirmPersonRequest } from '../src/person-from-documents/handle-person-request.ts';
import { BIRTH_DATE, EMAIL, existingPerson, fakePersonWorkspace, personDocument, t1Facts } from '../src/person-from-documents/__tests__/person-fakes.ts';
import { TEST_SEAL_KEY } from '../src/review/__tests__/sealed-fixture.ts';
import { sealFingerprint, type SinFingerprint } from '../src/sin-fingerprint/sin-fingerprint.ts';

type Workspace = ReturnType<typeof fakePersonWorkspace>;

const FILER: SinFingerprint = { keyId: 'abcdefgh', hash: 'ab'.repeat(32) };
const OTHER: SinFingerprint = { ...FILER, hash: 'ba'.repeat(32) };
const sealed = (recordId: string, fingerprint: SinFingerprint) => sealFingerprint(recordId, fingerprint, TEST_SEAL_KEY);
const facts = t1Facts({ dateOfBirth: BIRTH_DATE, email: EMAIL });
const WRITES = ['createPerson', 'linkDocument', 'updatePerson', 'writePersonFingerprint'];
const writes = (workspace: Workspace) => workspace.calls.map((call) => call.kind).filter((kind) => WRITES.includes(kind));

const SCENES: [string, () => Workspace, Record<string, unknown>][] = [
  ['client with nothing but a name', () => fakePersonWorkspace({ facts, people: [existingPerson(1)] }), { link: id(1) }],
  ['client with another email', () => fakePersonWorkspace({ facts, people: [existingPerson(1, { primaryEmail: 'other@example.test' })] }), { link: id(1) }],
  ['client with another birth date', () => fakePersonWorkspace({ facts, people: [existingPerson(1, { dateOfBirth: '1979-01-01' })] }), { link: id(1) }],
  ['client already complete', () => fakePersonWorkspace({ facts, people: [existingPerson(1, { dateOfBirth: BIRTH_DATE, primaryEmail: EMAIL })] }), { link: id(1) }],
  ['new client', () => fakePersonWorkspace({ facts }), { create: true }],
  [
    'client holds a different SIN',
    () => fakePersonWorkspace({ facts, people: [existingPerson(1)], documentFingerprint: sealed(DOCUMENT_ID, FILER), personFingerprints: { [id(1)]: sealed(id(1), OTHER) } }),
    { link: id(1) },
  ],
  ['document still being read', () => fakePersonWorkspace({ facts, people: [existingPerson(1)], document: personDocument({ status: 'PROCESSING' }) }), { link: id(1) }],
  ['no approved name', () => fakePersonWorkspace({ facts: [], people: [existingPerson(1)] }), { link: id(1) }],
  ['role may not attach', () => fakePersonWorkspace({ facts, people: [existingPerson(1)], mayConfirm: false }), { link: id(1) }],
];

const log = console.log;
console.log = () => {};
console.error = () => {};
const lines: string[] = [];
let disagreements = 0;

for (const [name, build, choice] of SCENES) {
  const body = { documentId: DOCUMENT_ID, ...choice };
  const before = build();
  const preview = await handleAttachPreviewRequest({ body, actorId: ADVISOR, dependencies: before.dependencies });
  const after = build();
  const confirm = await handleConfirmPersonRequest({ body, actorId: ADVISOR, dependencies: after.dependencies });
  lines.push(`\n${name}`);
  lines.push(`  preview wrote: ${writes(before).length} things`);
  if (!preview.ok) {
    const words = refusalWords(preview.code);
    const same = !confirm.ok && confirm.code === preview.code && writes(after).length === 0;
    if (!same) disagreements += 1;
    lines.push(`  box says: ${words.title}. ${words.body}`);
    lines.push(`  the attach itself: ${same ? 'refused the same way, nothing written' : 'DISAGREES'}`);
    continue;
  }
  for (const row of preview.rows) {
    lines.push(`  ${FIELD_WORDS[row.field].padEnd(14)} now: ${fillValueWords(row.field, row.now).padEnd(22)} document: ${(row.onDocument === null ? '-' : fillValueWords(row.field, row.onDocument)).padEnd(22)} ${OUTCOME_WORDS[row.outcome]}`);
  }
  if (preview.kind === 'link') lines.push(`  box says: ${attachPromiseWords('return', preview.rows)}`);
  // counted on the stored client itself: how many of its fields the attach changed
  const stored = (workspace: Workspace) => JSON.stringify(workspace.state.people[0] ?? {});
  const [was, is] = [JSON.parse(stored(before)), JSON.parse(stored(after))] as Record<string, unknown>[];
  const changed = new Set(Object.keys(is).filter((key) => is[key] !== was[key]).map((key) => (key === 'firstName' || key === 'lastName' ? 'name' : key)));
  const filled = preview.rows.filter((row) => row.outcome === 'filled').length;
  const patched = changed.size;
  const agrees = confirm.ok && (preview.kind === 'create' || filled === patched);
  if (!agrees) disagreements += 1;
  lines.push(`  the attach itself: ${confirm.ok ? `done, ${preview.kind === 'create' ? 'client created' : `${patched} fields filled`}` : `refused ${confirm.code}`}${agrees ? '' : ' DISAGREES'}`);
  if (confirm.ok) lines.push(`  saved line: ${savedWords({ approvedValues: null, taxYear: null, rows: confirm.fill, notes: confirm.notes }) || '(title only)'}`);
}

lines.push(`\nrefusal codes with words: ${Object.keys(REFUSAL_WORDS).length}`);
lines.push(`scenes where the box and the attach disagree: ${disagreements} of ${SCENES.length}`);
console.log = log;
console.log(lines.join('\n'));
process.exitCode = disagreements === 0 ? 0 : 1;
