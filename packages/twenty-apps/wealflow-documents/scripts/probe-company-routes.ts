// #994/#986 evidence probe: for made-up company documents, what the company routes answer.
// Made-up names and numbers only; no document, no network. Run: node scripts/probe-company-routes.ts
import { handleCompanyMatchesRequest, handleConfirmCompanyRequest } from '../src/company/handle-company-request.ts';
import { ADVISOR, BUSINESS_NUMBER, DOCUMENT_ID, fakeWorkspace, id, NOW, t2Document, t2Facts } from '../src/company/__tests__/company-fakes.ts';
import { withReviewSeal } from '../src/review/__tests__/sealed-fixture.ts';

const NAME = 'Birchwood Sample Trading Ltd.';
const statementFact = (n: number, key: string, value: string) =>
  withReviewSeal({ ...t2Facts({ name: 'x' })[0], id: id(500 + n), fieldName: `financial_statements.${key}`, extractedValue: value });
const statement = t2Document({ documentFamily: 'CORPORATE_FINANCIALS' });
const onFile = { id: id(1), name: 'Birchwood Sample Trading Inc.', businessNumber: BUSINESS_NUMBER, taxYearEnd: '2023-12-31' };

const SCENES: [string, () => ReturnType<typeof fakeWorkspace>, Record<string, unknown>][] = [
  ['T2, name approved, no company on file: create', () => fakeWorkspace({ facts: t2Facts({ name: NAME, businessNumber: BUSINESS_NUMBER }) }), { create: true }],
  ['statements, name approved, no company on file: create', () => fakeWorkspace({ document: statement, facts: [statementFact(1, 'legal_name', NAME)] }), { create: true }],
  [
    'statements, number printed, same number on file: link',
    () => fakeWorkspace({ document: statement, facts: [statementFact(1, 'legal_name', NAME), statementFact(2, 'business_number', BUSINESS_NUMBER)], companies: [onFile] }),
    { link: onFile.id },
  ],
  ['statements, no name approved: create', () => fakeWorkspace({ document: statement, facts: [] }), { create: true }],
  ['T1 on the company routes: create', () => fakeWorkspace({ document: t2Document({ documentFamily: 'T1' }), facts: t2Facts({ name: NAME }) }), { create: true }],
];

const log = console.log;
console.log = () => {};
console.warn = () => {};
log('| Case | company-matches | confirm-company |');
log('|---|---|---|');
for (const [name, make, body] of SCENES) {
  const workspace = make();
  const listed = await handleCompanyMatchesRequest({ body: { documentId: DOCUMENT_ID }, actorId: ADVISOR, dependencies: workspace.dependencies });
  const listedWords = listed.ok ? `listed ${listed.matches.length}${listed.name === null ? ', no name' : ''}` : `refused ${listed.code}`;
  const confirmed = await handleConfirmCompanyRequest({ body: { documentId: DOCUMENT_ID, ...body }, actorId: ADVISOR, now: NOW, dependencies: workspace.dependencies });
  const confirmedWords = confirmed.ok ? (confirmed.created ? 'created' : 'linked') : `refused ${confirmed.code}`;
  log(`| ${name} | ${listedWords} | ${confirmedWords} |`);
}
