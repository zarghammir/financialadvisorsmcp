// #994: what the automatic step does with a T2 or statements, through the real engine and a fake
// Twenty. Made-up companies only. Run: node scripts/probe-auto-attach-company.ts
import { BUSINESS_NUMBER, OTHER_BUSINESS_NUMBER } from '../src/company/__tests__/company-fakes.ts';
import { company, document, fakeTwenty, linkOf, RC, run, statements, t2 } from '../src/auto-attach/__tests__/company-twenty-fake.ts';

const CASES: [string, Parameters<typeof fakeTwenty>[0]][] = [
  ['T2, number read, no company on file', {}],
  ['T2, same root on file, same name', { companies: [company(1)] }],
  ['T2, same root on file, other name', { companies: [company(1, { name: 'Northern Lights Bakery Inc.' })] }],
  ['T2, same name on file, other number', { companies: [company(1, { businessNumber: OTHER_BUSINESS_NUMBER })] }],
  ['T2, number held for review', { facts: t2().map((fact) => (fact.fieldName.endsWith('business_number') ? { ...fact, holdReason: 'low_confidence' } : fact)) }],
  ['Statements, no number printed', { documents: [document({ documentFamily: 'CORPORATE_FINANCIALS' })], facts: statements() }],
  ['Statements, number printed, same root on file', { documents: [document({ documentFamily: 'CORPORATE_FINANCIALS' })], facts: statements({ businessNumber: RC }), companies: [company(1, { businessNumber: BUSINESS_NUMBER })] }],
];

const quiet = console.log;
const rows: string[] = [];
for (const [name, setup] of CASES) {
  const twenty = fakeTwenty(setup);
  console.log = () => undefined;
  const outcome = await run(twenty);
  console.log = quiet;
  const link = linkOf(twenty);
  const code = 'code' in outcome ? ` ${outcome.code}` : '';
  rows.push(`| ${name} | ${outcome.outcome}${code} | ${link.companyId === null ? 'none' : 'company'} / ${link.personId === null ? 'none' : 'PERSON'} | ${link.clientSetBy ?? '-'} |`);
}
console.log(['| Case | step | document on company / person | set by |', '|---|---|---|---|', ...rows].join('\n'));
