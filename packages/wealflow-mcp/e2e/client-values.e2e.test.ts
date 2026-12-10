// #1319 client_values: "what is X for client Y in year Z" in the chat. Ways this could fail:
// - the wrong value: another client's, a spouse's, a turned-down one, a copy another page prints, a year printed for
//   comparison, a value on a turned-down document, or an edited value hidden behind the reading
// - an unsure or held value reads as checked: the row must say UNSURE or HELD, with the reason
// - the year, line-code or words filter lets the wrong rows through or drops the right ones
// - several clients match and the tool picks one; no client matches and the tool errors
// - a SIN leaves: a SIN field is asked for at all, or a SIN-shaped value or reason under another field name
// - a big client floods the chat: more than 100 rows, or no note when rows are left out
// - the read is not one client's: a value read without the owner filter
// - demo mode calls the CRM (it holds real client data); a value or name reaches stderr
// - the CRM hangs and the chat waits past the deadline
// #1324: telling the truth
// - a form still being read, or one that could not be read, answered as "not on file"
// - an advisor's name for a line (old three-digit code, tax paid, refund or balance owing, T4, French) not understood,
//   or understood as a looser words search that brings in other lines (net rental income for net income)
// - "this year" or "last year" picked quietly, or a year with no document not said
// - "everything" or words it cannot understand returning every value with no word why; long words said back in full

process.env.WEALFLOW_MCP_DEMO = '';
process.env.WEALFLOW_MCP_PAGES = '';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { closeAtEnd, endFileIfServerFails } from './server-exit.ts';
import { createServer, type Server } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { answerClientValues, crmValueSource, DEMO_VALUE_SOURCE, inEnglish, MAX_ROWS, type ClientValuesAnswer, type ValueRow, type ValueSource } from '../src/client-values.ts';
import { handleToolCall, TOOLS, type ServerContext } from '../src/tools.ts';
import { maskDeep, maskSin } from '../src/mask.ts';
import type { WealFlowConfig } from '../src/config.ts';
import { isSinFact } from '../../twenty-apps/wealflow-documents/src/review/facts-pane-model.ts';

const STATE_DIR = mkdtempSync(join(tmpdir(), 'wf-values-state-'));
const PACKAGE_ROOT = fileURLToPath(new URL('../', import.meta.url));
const SIN_SHAPED = /\d{3}\D{0,3}\d{3}\D{0,3}\d{3}/;
// Made up, and built at run time so no nine-digit run sits in this file.
const A_SIN = ['046', '454', '286'].join('');
const A_SIN_SPACED = ['046', '454', '286'].join(' ');
const A_SIN_COMMAS = ['046', '454', '286'].join(',');
const A_SIN_UNDERSCORES = ['046', '454', '286'].join('_');
// #1322: one digit per box, full-width digits, and an odd grouping
const A_SIN_BOXES = A_SIN.split('').join(' ');
const A_SIN_WIDE = A_SIN_SPACED.replace(/[0-9]/g, (digit) => String.fromCharCode(0xff10 + Number(digit)));
const A_SIN_ODD = `${A_SIN.slice(0, 5)} ${A_SIN.slice(5)}`;

// ---- a small fake CRM that answers like Twenty's REST API (filters, fields, 200 a page) ----

type FakeRecord = Record<string, unknown>;
const fakeId = (tag: string): string => `${tag}-beef-4bad-8ace-facefeedbead`;
const AVERY = fakeId('aaaa0001');
const RILEY = fakeId('aaaa0002');
const BULK = fakeId('aaaa0003');
const CASEY = fakeId('aaaa0004');
const JORDAN = fakeId('aaaa0005');
const SAM = fakeId('aaaa0006');
const TAYLOR = fakeId('aaaa0007');
const ROBIN = fakeId('aaaa0008');
// #1339: a notice with only its "Amount due:" row, and a notice with both owing rows
const DREW = fakeId('aaaa0009');
const PARKER = fakeId('aaaa000a');
const HOLDINGS = fakeId('cccc0001');
// #1339: a company with made-up t1. and noa. line rows (real data never has them)
const MAPLE = fakeId('cccc0002');
const doc = (tag: string): string => fakeId(`dddd${tag}`);

const PEOPLE: FakeRecord[] = [
  { id: AVERY, name: { firstName: 'Avery', lastName: 'Example' }, city: 'Toronto', dateOfBirth: null },
  { id: RILEY, name: { firstName: 'Riley', lastName: 'Example' }, city: 'Ottawa', dateOfBirth: null },
  { id: BULK, name: { firstName: 'Morgan', lastName: 'Bulk' }, city: 'Halifax', dateOfBirth: null },
  { id: CASEY, name: { firstName: 'Casey', lastName: 'Sample' }, city: 'Regina', dateOfBirth: null },
  { id: JORDAN, name: { firstName: 'Jordan', lastName: 'Pending' }, city: 'Victoria', dateOfBirth: null },
  { id: SAM, name: { firstName: 'Quinn', lastName: 'Waiting' }, city: 'Moncton', dateOfBirth: null },
  // #1333 review: a T1 and a notice with its own line rows; a notice only
  { id: TAYLOR, name: { firstName: 'Taylor', lastName: 'Lines' }, city: 'Kelowna', dateOfBirth: null },
  { id: ROBIN, name: { firstName: 'Robin', lastName: 'Notice' }, city: 'Fredericton', dateOfBirth: null },
  { id: DREW, name: { firstName: 'Drew', lastName: 'Dueonly' }, city: 'Sudbury', dateOfBirth: null },
  { id: PARKER, name: { firstName: 'Parker', lastName: 'Bothrows' }, city: 'Kamloops', dateOfBirth: null },
];
const COMPANIES: FakeRecord[] = [
  { id: HOLDINGS, name: 'Example Holdings Inc', address: { addressCity: 'Toronto', addressState: 'ON' }, taxYearEnd: null },
  { id: MAPLE, name: 'Maple Ledger Co', address: { addressCity: 'Halifax', addressState: 'NS' }, taxYearEnd: null },
];
const DOCUMENTS: FakeRecord[] = [
  { id: doc('0001'), personId: AVERY, companyId: null, documentFamily: 'T1', year: 2025, status: 'READY' },
  { id: doc('0002'), personId: AVERY, companyId: null, documentFamily: 'T1', year: 2024, status: 'READY' },
  { id: doc('0003'), personId: AVERY, companyId: null, documentFamily: 'NOA', year: 2025, status: 'READY' },
  { id: doc('0004'), personId: AVERY, companyId: null, documentFamily: 'T1', year: 2023, status: 'REJECTED' },
  { id: doc('0005'), personId: RILEY, companyId: null, documentFamily: 'T1', year: 2025, status: 'READY' },
  { id: doc('0006'), personId: BULK, companyId: null, documentFamily: 'T1', year: 2025, status: 'READY' },
  { id: doc('0007'), personId: null, companyId: HOLDINGS, documentFamily: 'T2', year: 2025, status: 'READY' },
  { id: doc('0008'), personId: CASEY, companyId: null, documentFamily: 'T1', year: 2025, status: 'READY' },
  // #1324: one form read, one being read, one that could not be read, and last year's notice
  { id: doc('0009'), personId: JORDAN, companyId: null, documentFamily: 'T1', year: 2025, status: 'READY' },
  { id: doc('0010'), personId: JORDAN, companyId: null, documentFamily: 'NOA', year: 2025, status: 'PROCESSING' },
  { id: doc('0011'), personId: JORDAN, companyId: null, documentFamily: 'T1', year: 2024, status: 'FAILED' },
  { id: doc('0012'), personId: JORDAN, companyId: null, documentFamily: 'NOA', year: 2024, status: 'READY' },
  // only a form just uploaded, its year not read yet
  { id: doc('0013'), personId: SAM, companyId: null, documentFamily: 'T1', year: null, status: 'UPLOADED' },
  { id: doc('0014'), personId: TAYLOR, companyId: null, documentFamily: 'T1', year: 2025, status: 'READY' },
  { id: doc('0015'), personId: TAYLOR, companyId: null, documentFamily: 'NOA', year: 2025, status: 'READY' },
  { id: doc('0016'), personId: ROBIN, companyId: null, documentFamily: 'NOA', year: 2025, status: 'READY' },
  { id: doc('0017'), personId: null, companyId: MAPLE, documentFamily: 'T2', year: 2025, status: 'READY' },
  { id: doc('0018'), personId: DREW, companyId: null, documentFamily: 'NOA', year: 2025, status: 'READY' },
  { id: doc('0019'), personId: PARKER, companyId: null, documentFamily: 'NOA', year: 2025, status: 'READY' },
];

let factCount = 0;
const fact = (owner: { personId?: string; companyId?: string }, document: string, fieldName: string, extractedValue: string, status: string, valueYear: number | null, extra: FakeRecord = {}): FakeRecord => {
  factCount += 1;
  return {
    id: fakeId(`ffff${factCount.toString(16).padStart(4, '0')}`),
    personId: owner.personId ?? null,
    companyId: owner.companyId ?? null,
    extractedDocumentId: document,
    fieldName,
    extractedValue,
    editedValue: null,
    status,
    holdReason: null,
    extractionState: null,
    valueYear,
    valueYearBasis: 'DOCUMENT',
    subject: owner.companyId === undefined ? 'HOLDER' : 'COMPANY',
    ...extra,
  };
};
const avery = { personId: AVERY };
const FACTS: FakeRecord[] = [
  fact(avery, doc('0001'), 't1.line_15000_total_income', '50000.00', 'APPROVED', 2025),
  fact(avery, doc('0001'), 't1.line_26000', '45000.00', 'EDITED', 2025, { editedValue: '45,500' }),
  fact(avery, doc('0001'), 't1.line_48500', '120.00', 'PENDING', null),
  fact(avery, doc('0001'), 't1.line_10100', '40000.00', 'PENDING', null, { holdReason: `Two readings differ; the slip shows ${A_SIN_SPACED} beside it.` }),
  // a line found blank whose reason only says so
  fact(avery, doc('0001'), 't1.line_12000', '', 'PENDING', 2025, { extractionState: 'blank', holdReason: 'This tax line is blank on the uploaded form.' }),
  // never in an answer: a copy another page prints, a turned-down value, the spouse's value
  fact(avery, doc('0001'), 't1.line_15000.on_schedule_1', '999.00', 'APPROVED', 2025),
  fact(avery, doc('0001'), 't1.line_23600', '1.00', 'REJECTED', 2025),
  fact(avery, doc('0001'), 't1.line_15000', '7777.00', 'APPROVED', 2025, { subject: 'SPOUSE' }),
  // a SIN under its own field is never asked for; one under another field name is hidden
  fact(avery, doc('0001'), 't1.identification.sin', A_SIN, 'APPROVED', 2025),
  fact(avery, doc('0001'), 't1.line_30000', A_SIN_SPACED, 'APPROVED', 2025),
  // #1321 review: comma- and underscore-grouped SINs under names no deny-list knows are hidden, never an amount
  fact(avery, doc('0001'), 't1.line_31270', A_SIN_COMMAS, 'APPROVED', 2025),
  fact(avery, doc('0003'), 'noa.row_other_number', A_SIN_UNDERSCORES, 'APPROVED', 2025),
  // #1321 review: names that still name a SIN; their values are never read
  ...['t1.spouseSin', 't1.sinNumber', 't1.taxpayerSIN2', 'noa.row_numero_d_assurance_sociale', 'noa.row_nas']
    .map((fieldName) => fact(avery, doc(fieldName.startsWith('noa.') ? '0003' : '0001'), fieldName, A_SIN, 'APPROVED', 2025)),
  fact(avery, doc('0002'), 't1.line_15000_total_income', '48000.00', 'APPROVED', 2024),
  // the year before, printed on the 2024 form for comparison: not 2024's value
  fact(avery, doc('0002'), 't1.line_15000_total_income', '40000.00', 'APPROVED', 2023),
  fact(avery, doc('0003'), 'noa.total_income', '50000.00', 'PENDING', null),
  fact(avery, doc('0003'), 'noa.rrsp_deduction_limit', '9000.00', 'APPROVED', 2026, { valueYearBasis: 'NEXT_YEAR' }),
  // on a turned-down document
  fact(avery, doc('0004'), 't1.line_15000', '3.00', 'APPROVED', 2023),
  fact({ personId: RILEY }, doc('0005'), 't1.line_15000', '1.00', 'APPROVED', 2025),
  ...Array.from({ length: 150 }, (_, index) => fact({ personId: BULK }, doc('0006'), `t1.line_${20000 + index}`, `${index + 1}.00`, 'APPROVED', 2025)),
  fact({ companyId: HOLDINGS }, doc('0007'), 't2_schedule_50.t2_line_300', '9000.00', 'APPROVED', 2025),
  // #1322: SINs in the forms the mask missed, under names that say nothing, and one under a new SIN spelling
  fact({ personId: CASEY }, doc('0008'), 't1.identification.notes_boxes', `S I N: ${A_SIN_BOXES}`, 'APPROVED', 2025),
  fact({ personId: CASEY }, doc('0008'), 't1.identification.notes_wide', A_SIN_WIDE, 'APPROVED', 2025),
  fact({ personId: CASEY }, doc('0008'), 't1.identification.notes_odd', A_SIN_ODD, 'APPROVED', 2025),
  fact({ personId: CASEY }, doc('0008'), 't1.identification.ssn', A_SIN_SPACED, 'APPROVED', 2025),
  fact({ personId: CASEY }, doc('0008'), 't1.line_10100', '40000.00', 'PENDING', 2025, { holdReason: `${'Readings differ. '.repeat(17)}Box: ${A_SIN_BOXES}` }),
  // #1324: the lines advisors name in their own words
  ...([
    ['t1.line_15000', '72000.00'], ['t1.line_23600', '61000.00'], ['t1.line_12600', '1200.00'], ['t1.line_10100_employment_income', '70000.00'],
    ['t1.line_43500', '9100.00'], ['t1.line_48400', '650.00'], ['t1.line_20800', '3000.00'],
  ] as const).map(([fieldName, value]) => fact({ personId: JORDAN }, doc('0009'), fieldName, value, 'APPROVED', 2025)),
  fact({ personId: JORDAN }, doc('0012'), 'noa.refund', '480.00', 'APPROVED', 2024),
  fact({ personId: JORDAN }, doc('0012'), 'noa.net_income', '59000.00', 'APPROVED', 2024),
  fact({ personId: JORDAN }, doc('0012'), 'noa.rrsp_deduction_limit', '11000.00', 'APPROVED', 2025, { valueYearBasis: 'NEXT_YEAR' }),
  fact({ companyId: HOLDINGS }, doc('0007'), 't2_schedule_50.t2_line_770', '1500.00', 'APPROVED', 2025),
  // schedule 1's own line 300: not the T2's line 300, so never the company's net income (#1333 review)
  fact({ companyId: HOLDINGS }, doc('0007'), 't2_schedule_50.schedule_1_line_300', '250.00', 'APPROVED', 2025),
  // a T2 line on a page with no form number (t2-rows.ts rowFieldName): still the T2's line
  fact({ companyId: HOLDINGS }, doc('0007'), 't2_schedule_50.line_360', '8000.00', 'APPROVED', 2025),
  // the notice's own line rows, as the notice reader names them (noa-rows.ts rowName): with a T1, and alone
  fact({ personId: TAYLOR }, doc('0014'), 't1.line_15000_total_income', '72000.00', 'APPROVED', 2025),
  fact({ personId: TAYLOR }, doc('0014'), 't1.line_43500_total_payable', '9100.00', 'APPROVED', 2025),
  fact({ personId: TAYLOR }, doc('0015'), 'noa.line_15000_total_income', '72000.00', 'APPROVED', 2025),
  fact({ personId: TAYLOR }, doc('0015'), 'noa.line_43500_total_payable', '9100.00', 'APPROVED', 2025),
  fact({ personId: TAYLOR }, doc('0015'), 'noa.line_26000_taxable_income', '61000.00', 'APPROVED', 2025),
  fact({ personId: TAYLOR }, doc('0015'), 'noa.line_48400', '650.00', 'APPROVED', 2025),
  fact({ personId: ROBIN }, doc('0016'), 'noa.line_15000_total_income', '40000.00', 'APPROVED', 2025),
  fact({ personId: ROBIN }, doc('0016'), 'noa.line_43500_total_payable', '5000.00', 'APPROVED', 2025),
  fact({ personId: ROBIN }, doc('0016'), 'noa.line_26000_taxable_income', '35000.00', 'APPROVED', 2025),
  // #1339: the notice's "Balance due" row, which has no line code (summary.balance_due in noa-rows.json)
  fact({ personId: ROBIN }, doc('0016'), 'noa.row_balance_due', '1250.00', 'APPROVED', 2025),
  // #1339: the account summary's "Amount due:" row (account_summary.amount_due), alone and beside the balance due
  fact({ personId: DREW }, doc('0018'), 'noa.row_amount_due', '840.00', 'APPROVED', 2025),
  fact({ personId: PARKER }, doc('0019'), 'noa.row_amount_due', '310.00', 'APPROVED', 2025),
  fact({ personId: PARKER }, doc('0019'), 'noa.row_balance_due', '310.00', 'PENDING', 2025),
  // #1339: a company's T2 line 300, and made-up T1 and notice rows under the same number that are a person's only
  fact({ companyId: MAPLE }, doc('0017'), 't2_schedule_50.t2_line_300', '7000.00', 'APPROVED', 2025),
  fact({ companyId: MAPLE }, doc('0017'), 'noa.line_300', '4321.00', 'APPROVED', 2025),
  fact({ companyId: MAPLE }, doc('0017'), 't1.line_300', '4322.00', 'APPROVED', 2025),
  // a business number is not a value for the chat
  fact({ companyId: HOLDINGS }, doc('0007'), 't2_schedule_50.parties.business_number', ['12345', '6789', 'RC0001'].join(''), 'APPROVED', 2025),
];
const SIN_NAMED = new Set(['t1.spouseSin', 't1.sinNumber', 't1.taxpayerSIN2', 'noa.row_numero_d_assurance_sociale', 'noa.row_nas']);
const idsOf = (predicate: (record: FakeRecord) => boolean): string[] => FACTS.filter(predicate).map((record) => String(record.id));
// The fact ids every value read asked for.
const valueIdsAsked = (crm: FakeCrm): string[] => crm.requests
  .filter((url) => url.startsWith('/rest/extractedFacts') && /fields=[^&]*Value/.test(url))
  .flatMap((url) => (/id\[in\]:\[([^\]]*)\]/.exec(url)?.[1] ?? '').split(',').map((id) => id.replace(/"/g, '')));

const COLLECTIONS: Record<string, FakeRecord[]> = { people: PEOPLE, companies: COMPANIES, extractedDocuments: DOCUMENTS, extractedFacts: FACTS };
const FIELD_NAMES: Record<string, string[]> = {
  people: ['id', 'name', 'city', 'dateOfBirth'],
  companies: ['id', 'name', 'address', 'taxYearEnd'],
  extractedDocuments: ['id', 'title', 'person', 'company', 'documentFamily', 'year', 'status', 'pagesReadAt'],
  extractedFacts: ['id', 'person', 'company', 'extractedDocument', 'fieldName', 'extractedValue', 'editedValue', 'status', 'holdReason', 'extractionState', 'valueYear', 'valueYearBasis', 'subject'],
};
const FILTERABLE: Record<string, string[]> = {
  people: ['id', 'name.firstName', 'name.lastName'],
  companies: ['id', 'name'],
  extractedDocuments: ['id', 'personId', 'companyId', 'status'],
  extractedFacts: ['id', 'personId', 'companyId', 'extractedDocumentId', 'fieldName', 'status'],
};
const MANY_TO_ONE = new Set(['person', 'company', 'extractedDocument']);

type Filter = { conjunction: 'and' | 'or'; children: Filter[] } | { path: string; comparator: string; value: string | string[] };
const splitTopLevel = (content: string): string[] => {
  const parts: string[] = [];
  let current = '';
  let depth = 0;
  let inQuote = false;
  for (const character of content) {
    if (character === '"') inQuote = !inQuote;
    else if (!inQuote && (character === '(' || character === '[')) depth += 1;
    else if (!inQuote && (character === ')' || character === ']')) depth -= 1;
    else if (!inQuote && character === ',' && depth === 0) {
      parts.push(current);
      current = '';
      continue;
    }
    current += character;
  }
  parts.push(current);
  return parts;
};
const unquote = (value: string): string => (/^".*"$/.test(value) ? value.slice(1, -1) : value);
const parseFilter = (text: string): Filter => {
  const group = /^(and|or)\((.*)\)$/.exec(text);
  if (group !== null) return { conjunction: group[1] as 'and' | 'or', children: splitTopLevel(group[2]).map(parseFilter) };
  const base = /^([^[]+)\[([a-zA-Z]+)\]:(.+)$/.exec(text);
  if (base === null) throw new Error(`bad filter ${text}`);
  const [, path, comparator, raw] = base;
  if (comparator === 'in') return { path, comparator, value: splitTopLevel(raw.slice(1, -1)).map(unquote) };
  return { path, comparator, value: unquote(raw) };
};
const likeToRegex = (pattern: string, flags: string): RegExp => new RegExp(`^${pattern.replace(/[.*+?^${}()|\\[\]]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.')}$`, flags);
const matches = (record: FakeRecord, filter: Filter, collection: string): boolean => {
  if ('conjunction' in filter) {
    const results = filter.children.map((child) => matches(record, child, collection));
    return filter.conjunction === 'and' ? results.every(Boolean) : results.some(Boolean);
  }
  if (!FILTERABLE[collection].includes(filter.path)) throw new Error(`unknown filter field ${filter.path}`);
  let actual: unknown = record;
  for (const key of filter.path.split('.')) actual = (actual as FakeRecord | null | undefined)?.[key];
  if (actual === null || actual === undefined) return false;
  const text = String(actual);
  switch (filter.comparator) {
    case 'eq': return text === filter.value;
    case 'in': return (filter.value as string[]).includes(text);
    case 'like': return likeToRegex(String(filter.value), 's').test(text);
    case 'ilike': return likeToRegex(String(filter.value), 'is').test(text);
    default: throw new Error(`unknown comparator ${filter.comparator}`);
  }
};

// sinValuesServed: every SIN fact whose value the fake sent back. The tool must never ask for one.
type FakeCrm = { url: string; requests: string[]; sinValuesServed: string[]; close: () => Promise<void> };
const startFakeCrm = async (options: { hang?: boolean } = {}): Promise<FakeCrm> => {
  const requests: string[] = [];
  const sinValuesServed: string[] = [];
  const server: Server = createServer((request, response) => {
    requests.push(decodeURIComponent(request.url ?? ''));
    if (options.hang === true) return;
    const url = new URL(request.url ?? '/', 'http://localhost');
    const collection = url.pathname.replace('/rest/', '');
    const records = COLLECTIONS[collection];
    response.setHeader('content-type', 'application/json');
    try {
      if (records === undefined) throw new Error('unknown collection');
      const fields = (url.searchParams.get('fields') ?? '').split(',').filter((name) => name !== '');
      for (const field of fields) if (!FIELD_NAMES[collection].includes(field)) throw new Error(`unknown field ${field}`);
      const rawFilter = url.searchParams.get('filter');
      const filter = rawFilter === null ? undefined : parseFilter(rawFilter);
      const found = records.filter((record) => filter === undefined || matches(record, filter, collection));
      const after = url.searchParams.get('starting_after');
      const start = after === null ? 0 : found.findIndex((record) => record.id === after) + 1;
      const limit = Math.min(Number(url.searchParams.get('limit') ?? '60'), 200);
      const slice = found.slice(start, start + limit);
      const data = slice.map((record) => {
        const picked: FakeRecord = { id: record.id };
        for (const field of fields) {
          if (MANY_TO_ONE.has(field)) picked[`${field}Id`] = record[`${field}Id`];
          else picked[field] = record[field];
        }
        const valueSent = fields.includes('extractedValue') || fields.includes('editedValue');
        if (collection === 'extractedFacts' && valueSent && isSinFact(String(record.fieldName ?? ''))) sinValuesServed.push(String(record.id));
        return picked;
      });
      response.end(JSON.stringify({
        data: { [collection]: data },
        totalCount: found.length,
        pageInfo: { hasNextPage: start + limit < found.length, endCursor: slice.length > 0 ? slice[slice.length - 1].id : null },
      }));
    } catch (error) {
      response.statusCode = 400;
      response.end(JSON.stringify({ error: (error as Error).message }));
    }
  });
  closeAtEnd(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    sinValuesServed,
    close: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
};

const configFor = (apiUrl: string): WealFlowConfig => ({
  apiUrl,
  apiKey: undefined,
  modelProvider: 'claude-local',
  claudeAdapterPort: 0,
  modelBaseUrl: '',
  modelApiKey: undefined,
  modelName: undefined,
  stateDir: STATE_DIR,
  demo: false,
});

const withCrm = async (work: (source: ValueSource, crm: FakeCrm) => Promise<void>): Promise<void> => {
  const crm = await startFakeCrm();
  try {
    await work(crmValueSource(configFor(crm.url)), crm);
  } finally {
    await crm.close();
  }
};

type Found = Extract<ClientValuesAnswer, { found: 'client' }>;
const clientAnswer = (answer: ClientValuesAnswer): Found => {
  assert.equal(answer.found, 'client', JSON.stringify(answer));
  return answer as Found;
};
const brief = (rows: readonly ValueRow[]): string[] => rows.map((row) => `${row.document} ${row.line ?? '-'} ${row.name}: ${row.value} ${row.status}`);

// ---- found, and the filters ----

test('found: a client\'s value for a year comes back with its line, name, year, document and status', async () => {
  await withCrm(async (source, crm) => {
    const answer = clientAnswer(await answerClientValues(source, { client: 'Avery', year: '2025', line: 'total income' }));
    assert.deepEqual(answer.client, { id: AVERY, kind: 'person', name: 'Avery Example' });
    assert.deepEqual(brief(answer.rows), [
      'T1 2025 15000 Total income: $50,000 checked',
      'NOA 2025 15000 Total income: $50,000 unsure',
    ]);
    assert.equal(answer.rows[0].taxYear, 2025);
    assert.equal(answer.rows[0].reason, undefined);
    assert.match(answer.rows[1].reason ?? '', /^UNSURE: /);
    assert.match(answer.notes[0], /1 value is UNSURE and 0 values are HELD/);
    // only that client's values were read: every fact read carries the owner filter
    const factReads = crm.requests.filter((url) => url.startsWith('/rest/extractedFacts'));
    assert.ok(factReads.length >= 2);
    for (const url of factReads) assert.ok(url.includes(`personId[eq]:"${AVERY}"`), url);
    // the first read never asks for a value; the second asks only for the listed rows' values, by id
    const valueReads = factReads.filter((url) => /fields=[^&]*Value/.test(url));
    assert.equal(valueReads.length, 1);
    assert.ok(valueReads[0].includes('id[in]:['));
  });
});

test('year filter: only that year\'s values; a year printed for comparison is not that year\'s; a next-year value answers for its year', async () => {
  await withCrm(async (source) => {
    const in2024 = clientAnswer(await answerClientValues(source, { client: 'Avery', year: '2024' }));
    assert.deepEqual(brief(in2024.rows), ['T1 2024 15000 Total income: $48,000 checked']);
    const rrsp = clientAnswer(await answerClientValues(source, { client: 'Avery', year: '2026', line: 'RRSP limit' }));
    assert.deepEqual(brief(rrsp.rows), ['NOA 2025 - RRSP deduction limit: $9,000 checked']);
    assert.equal(rrsp.rows[0].forYear, 2026);
    // a year typed in the words counts too
    const typed = clientAnswer(await answerClientValues(source, { client: 'Avery', line: 'total income 2024' }));
    assert.deepEqual(brief(typed.rows), ['T1 2024 15000 Total income: $48,000 checked']);
    // a year with no value says which years have one
    const none = clientAnswer(await answerClientValues(source, { client: 'Avery', year: '2022', line: '15000' }));
    assert.deepEqual(none.rows, []);
    assert.match(none.notes.join(' '), /No value for "15000" in 2022 is on file for this client\. It is on file for 2025, 2024\./);
    await assert.rejects(answerClientValues(source, { client: 'Avery', year: '25' }), /four-digit tax year/);
  });
});

test('line-code filter: the line on every form, the notice\'s figure beside it; never a copy, the spouse\'s, a turned-down value or another client\'s', async () => {
  await withCrm(async (source, crm) => {
    const answer = clientAnswer(await answerClientValues(source, { client: 'Avery', line: '15000' }));
    assert.deepEqual(brief(answer.rows), [
      'T1 2025 15000 Total income: $50,000 checked',
      'NOA 2025 15000 Total income: $50,000 unsure',
      'T1 2024 15000 Total income: $48,000 checked',
    ]);
    assert.ok(crm.requests.some((url) => url.includes('fieldName[ilike]:"%15000%"')), 'a code narrows the read');
    const withWord = clientAnswer(await answerClientValues(source, { client: 'Avery', line: 'line 15000', year: '2024' }));
    assert.deepEqual(brief(withWord.rows), ['T1 2024 15000 Total income: $48,000 checked']);
  });
});

test('words filter: the edited value, an unsure one and a held one, each marked with the reason', async () => {
  await withCrm(async (source) => {
    const taxable = clientAnswer(await answerClientValues(source, { client: 'Avery', line: 'taxable income' }));
    assert.deepEqual(brief(taxable.rows), ['T1 2025 26000 Taxable income: $45,500 checked']);
    const owing = clientAnswer(await answerClientValues(source, { client: 'Avery', line: 'balance owing' }));
    assert.deepEqual(brief(owing.rows), ['T1 2025 48500 Balance owing: $120 unsure']);
    assert.equal(owing.rows[0].reason, 'UNSURE: read from the form; no advisor has checked it yet.');
    const employment = clientAnswer(await answerClientValues(source, { client: 'Avery', line: 'employment income' }));
    assert.equal(employment.rows.length, 1);
    assert.equal(employment.rows[0].status, 'held');
    assert.match(employment.rows[0].reason ?? '', /^HELD: Two readings differ/);
    assert.match(employment.notes[0], /0 values are UNSURE and 1 value is HELD/);
    const blank = clientAnswer(await answerClientValues(source, { client: 'Avery', line: '12000' }));
    assert.deepEqual(blank.rows.map((row) => [row.document, row.line, row.value, row.status]), [['T1 2025', '12000', 'blank', 'unsure']]);
    assert.match(blank.rows[0].reason ?? '', /^UNSURE: blank on the form/);
  });
});

// ---- #1324: telling the truth ----

const TODAY = new Date(2026, 11, 8, 10);
const ask = (source: ValueSource, client: string, line?: string, year?: string): Promise<Found> =>
  answerClientValues(source, { client, ...(line === undefined ? {} : { line }), ...(year === undefined ? {} : { year }) }, undefined, TODAY).then(clientAnswer);
// Any wording that says a value or a year is on file, or is not. Only the two instructions that forbid saying it, and
// the note that every year on file is given, are left out first (#1333 review).
const saysOnFile = (notes: readonly string[]): boolean => /on file/i.test(notes.join(' | ')
  .replace(/[Nn]ever say (?:it|a value from these) is not on file/g, '')
  .replace(/every year on file is given/g, ''));

test('being read or could not be read is said plainly, and a missing value then is never "not on file"', async () => {
  await withCrm(async (source) => {
    // a value found beside a form still being read: the value, and the form named
    const net = await ask(source, 'Jordan', 'net income', '2025');
    assert.deepEqual(brief(net.rows), ['T1 2025 23600 Net income: $61,000 checked']);
    assert.deepEqual(net.unread, [{ document: 'NOA 2025', state: 'being read' }]);
    assert.ok(net.notes.some((note) => note.startsWith('NOA 2025 is still being read, so its values are not here yet')), net.notes.join(' | '));
    // nothing found, and the year's form could not be read: said, and never "not on file"
    const failed = await ask(source, 'Jordan', 'total income', '2024');
    assert.deepEqual(failed.rows, []);
    assert.deepEqual(failed.unread, [{ document: 'T1 2024', state: 'could not be read' }]);
    const said = failed.notes.join(' | ');
    assert.match(said, /T1 2024 could not be read, so its values are missing; a person needs to look at it in WealFlow\./);
    assert.match(said, /No value for "total income" in 2024 has been read yet, because of the documents above\. Never say it is not on file\./);
    assert.ok(!saysOnFile(failed.notes), said);
    // no year asked: every form not read is named, newest first
    const both = await ask(source, 'Jordan', 'net income');
    assert.deepEqual(both.unread, [{ document: 'NOA 2025', state: 'being read' }, { document: 'T1 2024', state: 'could not be read' }]);
    assert.deepEqual(brief(both.rows), ['T1 2025 23600 Net income: $61,000 checked', 'NOA 2024 23600 Net income: $59,000 checked']);
    // a client whose only form was just uploaded, its year not read yet: whatever is asked, it is being read
    // (#1333 review: never "There is no document for 2025 on file" beside it, however the year is asked)
    for (const [line, year] of [[undefined, undefined], ['net income', '2025'], ['net income', 'last year'], ['net income last year', undefined], ['15000', '2023']] as const) {
      const sam = await ask(source, 'Quinn', line, year);
      assert.deepEqual(sam.rows, []);
      assert.deepEqual(sam.unread, [{ document: 'a document with no year yet (T1)', state: 'being read' }]);
      assert.ok(!saysOnFile(sam.notes), sam.notes.join(' | '));
      assert.ok(!sam.notes.some((note) => note.startsWith('There is no document')), sam.notes.join(' | '));
      assert.match(sam.notes.join(' | '), /has been read yet/);
      assert.ok(sam.notes.some((note) => note.startsWith('A document with no year yet (T1) is still being read, so its values are not here yet')), sam.notes.join(' | '));
    }
    // the check itself sees every "on file" wording, and lets the two instructions through
    assert.ok(saysOnFile(['There is no document for 2025 on file for this client.']));
    assert.ok(saysOnFile(['No value for "x" is on file for this client.']));
    assert.ok(!saysOnFile(['Say so; never say a value from these is not on file.', 'Never say it is not on file.']))
    // a client with every form read has nothing to say about it
    const avery = await ask(source, 'Avery', '15000', '2025');
    assert.deepEqual(avery.unread, []);
    assert.ok(!avery.notes.some((note) => /being read|could not be read/.test(note)));
  });
  // the demo family: Lin Chen's notice is still being read
  const lin = clientAnswer(await answerClientValues(DEMO_VALUE_SOURCE, { client: 'Lin Chen', line: 'net income', year: '2025' }, undefined, TODAY));
  assert.deepEqual(lin.unread, [{ document: 'NOA 2025', state: 'being read' }]);
  assert.ok(!saysOnFile(lin.notes), lin.notes.join(' | '));
});

test('aliases: old three-digit codes, tax paid, refund or balance owing, T4, French words, each to its line', async () => {
  await withCrm(async (source, crm) => {
    const lines = async (line: string, year?: string, client = 'Jordan'): Promise<string[]> => brief((await ask(source, client, line, year)).rows);
    // net income is line 23600 only, never "net rental income"; the notice's net income comes beside it
    for (const line of ['net income', 'NET INCOME', 'revenu net', 'Revenu net', 'what is the net income', '236', 'line 236', '23600']) {
      assert.deepEqual(await lines(line, '2025'), ['T1 2025 23600 Net income: $61,000 checked'], line);
    }
    assert.ok(crm.requests.some((url) => url.includes('fieldName[ilike]:"%23600%"')), 'an alias narrows the read by its code');
    const old = await ask(source, 'Jordan', '150', '2025');
    assert.deepEqual(brief(old.rows), ['T1 2025 15000 Total income: $72,000 checked']);
    assert.ok(old.notes.includes('"150" was read as line 15000 (Total income); 150 is its old three-digit number.'), old.notes.join(' | '));
    for (const line of ['total income', 'revenu total']) assert.deepEqual(await lines(line, '2025'), ['T1 2025 15000 Total income: $72,000 checked'], line);
    // #1342 review: "tax paid" is the tax taken off the slips (line 43700), never this line
    for (const line of ['taxes', 'total tax payable', 'tax payable', 'impôt payable', '435']) {
      assert.deepEqual(await lines(line, '2025'), ['T1 2025 43500 Total payable: $9,100 checked'], line);
    }
    for (const line of ['T4', 't4 income', 'employment income', 'salary', 'revenu d\'emploi']) {
      assert.deepEqual(await lines(line, '2025'), ['T1 2025 10100 Employment income: $70,000 checked'], line);
    }
    // a refund is line 48400 and the notice's refund row, which has no line code
    for (const line of ['refund', 'remboursement']) {
      assert.deepEqual(await lines(line), ['T1 2025 48400 Refund: $650 checked', 'NOA 2024 - Refund: $480 checked'], line);
    }
    assert.ok(crm.requests.some((url) => url.includes('fieldName[in]:["noa.refund"]')), 'the notice row is in the read');
    const either = await ask(source, 'Jordan', 'refund or balance owing', '2025');
    assert.deepEqual(brief(either.rows), ['T1 2025 48400 Refund: $650 checked']);
    assert.ok(either.notes.includes('"refund or balance owing" was read as line 48400 (Refund) and line 48500 (Balance owing).'), either.notes.join(' | '));
    assert.deepEqual(await lines('refund or balance owing', '2025', 'Avery'), ['T1 2025 48500 Balance owing: $120 unsure']);
    for (const line of ['balance owing', 'solde dû', '485']) assert.deepEqual(await lines(line, '2025', 'Avery'), ['T1 2025 48500 Balance owing: $120 unsure'], line);
    // RRSP and REER find every RRSP value; the deduction alone is line 20800; plafond REER is the notice's limit
    for (const line of ['RRSP', 'REER']) {
      assert.deepEqual(await lines(line), ['T1 2025 20800 RRSP deduction: $3,000 checked', 'NOA 2024 - RRSP deduction limit: $11,000 checked'], line);
    }
    for (const line of ['RRSP deduction', 'déduction REER']) assert.deepEqual(await lines(line), ['T1 2025 20800 RRSP deduction: $3,000 checked'], line);
    for (const line of ['plafond REER', 'RRSP limit']) assert.deepEqual(await lines(line), ['NOA 2024 - RRSP deduction limit: $11,000 checked'], line);
    // a words search that is not an alias still works: "net rental income" is its own line
    assert.deepEqual(await lines('net rental income', '2025'), ['T1 2025 12600 Net rental income (loss): $1,200 checked']);
    // a company: its T2 lines have three digits, and the same words name them
    const company = async (line: string): Promise<string[]> => brief((await ask(source, HOLDINGS, line)).rows);
    for (const line of ['net income', '300', 'revenu net']) {
      assert.deepEqual(await company(line), ['T2 2025 300 Net income or loss for income tax purposes: $9,000 checked'], line);
    }
    for (const line of ['total tax payable', 'tax paid', '770']) assert.deepEqual(await company(line), ['T2 2025 770 Total tax payable: $1,500 checked'], line);
    // a name or a three-digit code is the line itself, never a schedule's own line with the same number (#1333 review)
    for (const line of ['net income', 'net income or loss', '300']) {
      const rows = (await ask(source, HOLDINGS, line)).rows;
      assert.ok(!rows.some((row) => row.value === '$250'), line);
    }
    // a words search still finds the schedule's line by its words
    assert.ok((await ask(source, HOLDINGS, 'schedule 1')).rows.some((row) => row.value === '$250'));
    // the notice's own line rows answer a name or an old code, beside the T1's, and alone (#1333 review)
    const taylor = async (line: string, client = 'Taylor'): Promise<string[]> => (await lines(line, '2025', client));
    const shown = { tax: await taylor('tax payable'), total: await taylor('total income'), taxable: await taylor('taxable income'), refund: await taylor('refund') };
    assert.deepEqual(shown.tax.length, 2, shown.tax.join(' | '));
    assert.ok(shown.tax.some((row) => row.startsWith('NOA 2025 43500 ') && row.endsWith('$9,100 checked')), shown.tax.join(' | '));
    assert.ok(shown.total.some((row) => row.startsWith('NOA 2025 15000 ')), shown.total.join(' | '));
    assert.ok(shown.taxable.some((row) => row.startsWith('NOA 2025 26000 ')), shown.taxable.join(' | '));
    assert.ok(shown.refund.some((row) => row.startsWith('NOA 2025 48400 ')), shown.refund.join(' | '));
    const alone = await ask(source, 'Robin', 'tax payable', '2025');
    assert.equal(alone.rows.length, 1);
    assert.match(brief(alone.rows)[0], /^NOA 2025 43500 .*\$5,000 checked$/);
    assert.ok(!alone.notes.some((note) => /on file/.test(note)), alone.notes.join(' | '));
    for (const line of ['total income', 'taxable income', '150', '260', '435']) assert.equal((await taylor(line, 'Robin')).length, 1, line);
    // a T2 line on a page with no form number is still the company's line
    assert.ok((await ask(source, HOLDINGS, 'taxable income')).rows.some((row) => row.value === '$8,000'));
    assert.ok((await ask(source, HOLDINGS, '360')).rows.some((row) => row.value === '$8,000'));
    // a built-in name is a word like any other, never the object's own function (#1333 review)
    for (const line of ['constructor', 'toString', 'revenu constructor', '__proto__', 'hasOwnProperty']) {
      const answer = await ask(source, 'Jordan', line, '2025');
      const text = JSON.stringify(answer);
      assert.ok(!/native code|function/i.test(text), `${line}: ${text.slice(0, 300)}`);
    }
    assert.equal(inEnglish('constructor revenu'), 'constructor income');
    assert.equal(inEnglish('toString'), 'tostring');
    // an English line with a built-in name is not taken as French, so its small words stay
    assert.equal(inEnglish('constructor de la'), 'constructor de la');
  });
});

test('#1339: a client with only a notice asked "balance owing" gets the notice\'s balance due', async () => {
  await withCrm(async (source, crm) => {
    for (const line of ['balance owing', 'balance due', 'amount owing', 'solde dû']) {
      const answer = await ask(source, 'Robin', line, '2025');
      assert.deepEqual(brief(answer.rows), ['NOA 2025 - Balance due: $1,250 checked'], line);
      assert.ok(!saysOnFile(answer.notes), `${line}: ${answer.notes.join(' | ')}`);
    }
    assert.ok(crm.requests.some((url) => url.includes('"noa.row_balance_due"')), 'the notice row is in the read');
    assert.deepEqual(brief((await ask(source, 'Robin', 'refund or balance owing', '2025')).rows), ['NOA 2025 - Balance due: $1,250 checked']);
    // a person with the T1's line still gets it, and only it
    assert.deepEqual(brief((await ask(source, 'Avery', 'balance owing', '2025')).rows), ['T1 2025 48500 Balance owing: $120 unsure']);
  });
});

test('#1339: the notice\'s "Amount due" row answers "balance owing", alone and beside the balance due, each labelled', async () => {
  await withCrm(async (source, crm) => {
    for (const line of ['balance owing', 'amount due', 'refund or balance owing']) {
      const alone = await ask(source, 'Drew', line, '2025');
      assert.deepEqual(brief(alone.rows), ['NOA 2025 - Amount due: $840 checked'], line);
      assert.ok(!saysOnFile(alone.notes), `${line}: ${alone.notes.join(' | ')}`);
      const both = brief((await ask(source, 'Parker', line, '2025')).rows).sort();
      assert.deepEqual(both, ['NOA 2025 - Amount due: $310 checked', 'NOA 2025 - Balance due: $310 unsure'], line);
    }
    assert.ok(crm.requests.some((url) => url.includes('"noa.row_amount_due"')), 'the notice row is in the read');
  });
});

test('#1339: a company\'s line is its T2 line; a t1. or noa. line row under the same number is a person\'s only', async () => {
  await withCrm(async (source) => {
    for (const line of ['net income', 'net income or loss', 'revenu net', '300']) {
      assert.deepEqual(brief((await ask(source, MAPLE, line)).rows), ['T2 2025 300 Net income or loss for income tax purposes: $7,000 checked'], line);
    }
  });
});

test('an old three-digit code and its five-digit code give the same rows, the notice\'s own line rows included', async () => {
  await withCrm(async (source) => {
    const lines = async (line: string, client: string): Promise<string[]> => brief((await ask(source, client, line)).rows);
    for (const [old, code] of [['150', '15000'], ['435', '43500'], ['260', '26000'], ['484', '48400'], ['236', '23600']]) {
      for (const client of ['Taylor', 'Robin', 'Jordan', 'Avery']) {
        const both = [await lines(old, client), await lines(code, client)];
        assert.deepEqual(both[0], both[1], `${client} ${old} ${code}`);
      }
    }
    assert.ok((await lines('435', 'Robin')).length === 1, 'a notice alone answers an old code');
  });
});

test('the tax year used is always said; "this year" and "last year" are counted from today and said; a year with no document is said', async () => {
  await withCrm(async (source) => {
    const plain = await ask(source, 'Avery', 'total income', '2025');
    assert.ok(plain.notes.includes('Tax year used: 2025. Tell the advisor which tax year this is.'), plain.notes.join(' | '));
    for (const year of ['last year', 'Last Year', 'previous year', 'l\'année dernière']) {
      const last = await ask(source, 'Avery', 'total income', year);
      assert.deepEqual(last.asked.years, [2025], year);
      assert.deepEqual(brief(last.rows), ['T1 2025 15000 Total income: $50,000 checked', 'NOA 2025 15000 Total income: $50,000 unsure'], year);
      assert.ok(last.notes.some((note) => note.startsWith(`Tax year used: 2025. "${year}" was taken as tax year 2025, counted from today (2026-12-08).`)), last.notes.join(' | '));
    }
    // in the words too
    const typed = await ask(source, 'Jordan', 'net income last year');
    assert.deepEqual(typed.asked.years, [2025]);
    assert.deepEqual(brief(typed.rows), ['T1 2025 23600 Net income: $61,000 checked']);
    assert.match(typed.notes.join(' | '), /"last year" was taken as tax year 2025/);
    // this year has no document yet: said, with the years that have one
    const now = await ask(source, 'Avery', 'total income', 'this year');
    assert.deepEqual(now.asked.years, [2026]);
    assert.deepEqual(now.rows, []);
    assert.ok(now.notes.includes('There is no document for 2026 on file for this client. Its documents are for 2025, 2024.'), now.notes.join(' | '));
    assert.match(now.notes.join(' | '), /"this year" was taken as tax year 2026, counted from today \(2026-12-08\)/);
    // (#1333 review) nothing for "this year": the year before is offered
    assert.ok(now.notes.includes('No value for "total income" in 2026 is on file for this client. It is on file for 2025, 2024. Try last year (2025).'), now.notes.join(' | '));
    assert.ok(!plain.notes.some((note) => note.includes('Try last year')), plain.notes.join(' | '));
    const typedNow = await ask(source, 'Avery', 'total income this year');
    assert.ok(typedNow.notes.some((note) => note.endsWith('Try last year (2025).')), typedNow.notes.join(' | '));
    // a literal 2026 was not "this year": no offer
    assert.ok(!(await ask(source, 'Avery', 'total income', '2026')).notes.some((note) => note.includes('Try last year')));
    const old = await ask(source, 'Avery', '15000', '2022');
    assert.ok(old.notes.includes('There is no document for 2022 on file for this client. Its documents are for 2025, 2024.'), old.notes.join(' | '));
    // a next-year value answers its year, so that year is not said to have nothing
    const room = await ask(source, 'Avery', 'RRSP limit', '2026');
    assert.equal(room.rows.length, 1);
    assert.ok(!room.notes.some((note) => note.startsWith('There is no document')), room.notes.join(' | '));
    // no year asked: said, with the years given
    const any = await ask(source, 'Avery', '15000');
    assert.ok(any.notes.includes('No tax year was asked, so every year on file is given (2025, 2024); each row says its tax year. Say which year each value is for.'), any.notes.join(' | '));
    await assert.rejects(answerClientValues(source, { client: 'Avery', year: 'next decade' }), /four-digit tax year, such as 2025, or "this year" or "last year"/);
  });
});

test('"everything" or "all" is no filter, and says so; words it cannot understand list everything and say why; echoes are short', async () => {
  await withCrm(async (source) => {
    const every = await ask(source, 'Jordan');
    assert.ok(every.rows.length >= 10);
    for (const line of ['everything', 'all', 'All values', 'all lines', 'tout', 'everything on file']) {
      const answer = await ask(source, 'Jordan', line);
      assert.deepEqual(brief(answer.rows), brief(every.rows), line);
      assert.ok(answer.notes.includes(`"${line}" means no line filter: every stored value is listed.`), answer.notes.join(' | '));
    }
    for (const line of ['???', 'the', 'what is', '净收入']) {
      const answer = await ask(source, 'Jordan', line);
      assert.deepEqual(brief(answer.rows), brief(every.rows), line);
      assert.ok(answer.notes.some((note) => note.startsWith(`No line words were understood in "${line}", so every stored value is listed.`)), answer.notes.join(' | '));
    }
    // understood words never get that note
    assert.ok(!(await ask(source, 'Jordan', 'net income')).notes.some((note) => note.startsWith('No line words')));
    // a long line is said back once, cut short, wherever it is said
    const long = `net income ${'and more words '.repeat(60)}`;
    const answer = await ask(source, 'Jordan', long, '2025');
    assert.ok((answer.asked.line ?? '').length <= 60, answer.asked.line);
    assert.ok(answer.asked.line?.endsWith('…'));
    const text = JSON.stringify(answer);
    assert.ok(!text.includes('and more words '.repeat(5)), 'never the whole line');
    for (const note of answer.notes) assert.ok(note.length < 400, note);
    // cut short after the mask, so no part of a SIN is left behind
    const sinLine = `${'x'.repeat(50)} ${A_SIN_SPACED}`;
    const masked = await ask(source, 'Jordan', sinLine);
    assert.ok(!SIN_SHAPED.test(JSON.stringify(masked)));
    assert.ok(!/\d{3}/.test(masked.asked.line ?? ''), masked.asked.line);
    // #1342: the note may name example line codes (15000), never a group of the SIN's digits
    for (const note of masked.notes.filter((item) => item.includes('xxxxx'))) assert.ok(!A_SIN_SPACED.split(' ').some((group) => note.includes(group)), note);
  });
});

// ---- which client ----

test('client not found: a plain answer, no values read', async () => {
  await withCrm(async (source, crm) => {
    const answer = await answerClientValues(source, { client: 'Nobody Here' });
    assert.equal(answer.found, 'none');
    assert.ok(!crm.requests.some((url) => url.startsWith('/rest/extractedFacts')));
    const byId = await answerClientValues(source, { client: fakeId('aaaa9999') });
    assert.deepEqual(byId, { found: 'none', message: 'No client has that id.' });
  });
});

test('more than one client matches: they are listed to ask which one, never guessed; an id then answers', async () => {
  await withCrm(async (source, crm) => {
    const answer = await answerClientValues(source, { client: 'Example', line: '15000' });
    assert.equal(answer.found, 'several');
    if (answer.found !== 'several') return;
    assert.match(answer.message, /Ask the advisor which one/);
    assert.deepEqual(answer.matches.map((match) => match.name).sort(), ['Avery Example', 'Example Holdings Inc', 'Riley Example']);
    assert.ok(!crm.requests.some((url) => url.startsWith('/rest/extractedFacts')), 'no value is read before the client is known');
    const riley = clientAnswer(await answerClientValues(source, { client: RILEY, line: '15000' }));
    assert.deepEqual(brief(riley.rows), ['T1 2025 15000 Total income: $1 checked']);
    const company = clientAnswer(await answerClientValues(source, { client: HOLDINGS, line: '300' }));
    assert.deepEqual(brief(company.rows), ['T2 2025 300 Net income or loss for income tax purposes: $9,000 checked']);
  });
});

// ---- the SIN ----

test('SIN: a SIN field is never asked for; a SIN-shaped value or reason under another field name never leaves', async () => {
  await withCrm(async (_source, crm) => {
    const context = { config: configFor(crm.url) } as ServerContext;
    const call = async (args: Record<string, unknown>): Promise<string> => (await handleToolCall('client_values', args, context)).content[0].text;
    const everything = await call({ client: 'Avery' });
    assert.ok(!SIN_SHAPED.test(everything), 'no SIN-shaped run in the answer');
    const parsed = JSON.parse(everything) as Found;
    const line30000 = parsed.rows.find((row) => row.line === '30000');
    assert.deepEqual([line30000?.value, line30000?.status, line30000?.reason], ['Hidden: looks like a SIN', 'held', 'HELD: the value looks like a SIN, so it is hidden.']);
    const held = parsed.rows.find((row) => row.line === '10100');
    assert.match(held?.reason ?? '', /\*\*\*-\*\*\*-\*\*\*/, 'the reason is masked');
    assert.ok(!parsed.rows.some((row) => row.name === 'SIN'));
    const asked = await call({ client: 'Avery', line: 'SIN' });
    assert.ok(!SIN_SHAPED.test(asked));
    assert.match(asked, /A SIN is never given in the chat/);
    assert.deepEqual(crm.sinValuesServed, [], 'the SIN fact\'s value was never asked for');
  });
});

test('SIN: comma- and underscore-grouped SINs under unknown field names are held as "looks like a SIN", never an amount', async () => {
  await withCrm(async (source) => {
    const answer = clientAnswer(await answerClientValues(source, { client: 'Avery' }));
    for (const line of ['31270']) {
      const row = answer.rows.find((item) => item.line === line);
      assert.deepEqual([row?.value, row?.status, row?.reason], ['Hidden: looks like a SIN', 'held', 'HELD: the value looks like a SIN, so it is hidden.'], line);
    }
    const other = answer.rows.find((item) => item.document === 'NOA 2025' && item.name === 'Other number');
    assert.deepEqual([other?.value, other?.status], ['Hidden: looks like a SIN', 'held']);
    assert.ok(!answer.rows.some((row) => /46,454,286/.test(row.value)), 'never read as an amount');
  });
});

test('SIN: camelCase Sin/SIN, assurance sociale and a whole-word nas are left out before the value read', async () => {
  await withCrm(async (source, crm) => {
    const answer = clientAnswer(await answerClientValues(source, { client: 'Avery' }));
    const named = idsOf((record) => SIN_NAMED.has(String(record.fieldName)));
    assert.equal(named.length, 5);
    const asked = valueIdsAsked(crm);
    assert.ok(asked.length > 0);
    for (const id of named) assert.ok(!asked.includes(id), `value read for ${FACTS.find((record) => record.id === id)?.fieldName}`);
    assert.ok(!JSON.stringify(answer).includes(A_SIN));
  });
});

test('mask: comma- and underscore-grouped SINs are masked in text and in nested data; ordinary amounts are not', () => {
  assert.equal(maskSin(`HELD: see ${A_SIN_COMMAS}`), 'HELD: see ***-***-***');
  assert.equal(maskSin(`HELD: see ${A_SIN_UNDERSCORES}`), 'HELD: see ***-***-***');
  assert.deepEqual(maskDeep({ reason: [`HELD: see ${A_SIN_COMMAS}`, { deep: A_SIN_UNDERSCORES }] }), { reason: ['HELD: see ***-***-***', { deep: '***-***-***' }] });
  for (const amount of ['$142,600.00', '$1,234,567.89', '14,380', '84210.00', '2025-12-31']) assert.equal(maskSin(amount), amount);
});

test('a business number is left out before the value read', async () => {
  await withCrm(async (source, crm) => {
    const answer = clientAnswer(await answerClientValues(source, { client: HOLDINGS }));
    assert.deepEqual(brief(answer.rows), ['T2 2025 300 Net income or loss for income tax purposes: $9,000 checked', 'T2 2025 300 Schedule 1: $250 checked', 'T2 2025 360 Line 360: $8,000 checked', 'T2 2025 770 Total tax payable: $1,500 checked']);
    const numbers = idsOf((record) => String(record.fieldName).endsWith('business_number'));
    assert.equal(numbers.length, 1);
    assert.ok(!valueIdsAsked(crm).includes(numbers[0]));
  });
});

test('a row whose value could not be read is held, never checked, whatever its review state', async () => {
  const noValues: ValueSource = { ...DEMO_VALUE_SOURCE, values: async () => [] };
  const answer = clientAnswer(await answerClientValues(noValues, { client: 'Wei Chen', year: '2025', line: 'net income' }));
  assert.deepEqual(answer.rows.map((row) => [row.value, row.status, row.reason]), [['not read', 'held', 'HELD: the value could not be read just now; ask again.']]);
});

// ---- the cap ----

test(`cap: at most ${MAX_ROWS} rows, with a note, and only those rows' values are read`, async () => {
  await withCrm(async (source, crm) => {
    const answer = clientAnswer(await answerClientValues(source, { client: 'Morgan Bulk' }));
    assert.equal(answer.rows.length, MAX_ROWS);
    assert.equal(answer.total, 150);
    assert.ok(answer.notes.some((note) => note === `Only the first ${MAX_ROWS} of 150 values are listed. Ask with a year or a line to narrow it.`), answer.notes.join(' | '));
    assert.equal(answer.rows[0].line, '20000');
    const valueReads = crm.requests.filter((url) => url.startsWith('/rest/extractedFacts') && /fields=[^&]*Value/.test(url));
    const idsAsked = valueReads.map((url) => (/id\[in\]:\[([^\]]*)\]/.exec(url)?.[1] ?? '').split(',').length).reduce((sum, count) => sum + count, 0);
    assert.equal(idsAsked, MAX_ROWS);
    const under = clientAnswer(await answerClientValues(source, { client: 'Avery' }));
    assert.ok(!under.notes.some((note) => note.startsWith('Only the first')));
  });
});

// ---- the deadline ----

test('a CRM that never answers gives a plain timeout answer within the deadline', async () => {
  const crm = await startFakeCrm({ hang: true });
  try {
    const started = Date.now();
    const answer = await answerClientValues(crmValueSource(configFor(crm.url)), { client: 'Avery' }, 200);
    assert.equal(answer.found, 'timeout');
    assert.ok(Date.now() - started < 2000);
  } finally {
    await crm.close();
  }
  // once the deadline passes, no further page is asked for
  let pages = 0;
  const slow: ValueSource = {
    ...DEMO_VALUE_SOURCE,
    facts: async (_kind, _id, _code, open) => {
      while (open()) {
        pages += 1;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return { records: [], complete: false };
    },
  };
  assert.equal((await answerClientValues(slow, { client: 'Wei Chen' }, 100)).found, 'timeout');
  const after = pages;
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(pages, after);
});

// ---- the tool, demo mode and stdio ----

test('the tool is for the model, steers to "what is X for client Y in year Z" questions and needs only the client', () => {
  const tool = TOOLS.find((item) => item.name === 'client_values');
  assert.ok(tool !== undefined);
  assert.match(tool.description, /what is X for client Y in year Z/);
  assert.match(tool.description, /unsure/);
  assert.match(tool.description, /held/);
  // #1324
  assert.match(tool.description, /being read or that could not be read/);
  assert.match(tool.description, /never say its values are not on file/);
  assert.match(tool.description, /which tax year/);
  const { line, year } = tool.inputSchema.properties as Record<string, { description: string }>;
  assert.match(year.description, /"this year" or "last year"/);
  assert.match(line.description, /tax paid, refund or balance owing, T4/);
  assert.match(line.description, /revenu net, plafond REER/);
  assert.match(line.description, /everything/);
  assert.deepEqual(tool.inputSchema.required, ['client']);
  assert.deepEqual(Object.keys(tool.inputSchema.properties).sort(), ['client', 'line', 'year']);
});

test('demo mode answers "Wei Chen 2025 net income" from the made-up family', async () => {
  const answer = clientAnswer(await answerClientValues(DEMO_VALUE_SOURCE, { client: 'Wei Chen', year: '2025', line: 'net income' }));
  assert.deepEqual(brief(answer.rows), ['NOA 2025 23600 Net income: $81,640 checked']);
  const lin = clientAnswer(await answerClientValues(DEMO_VALUE_SOURCE, { client: 'Lin Chen', line: '15000' }));
  assert.deepEqual(brief(lin.rows), ['T1 2025 15000 Total income: $61,480 unsure']);
});

type RpcAnswer = { result?: { content: Array<{ text: string }> }; error?: unknown };
const overStdio = async (env: Record<string, string>, calls: Array<Record<string, unknown>>): Promise<{ answers: RpcAnswer[]; stderr: string }> => {
  const childEnv: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined && !key.startsWith('WEALFLOW_')) childEnv[key] = value;
  Object.assign(childEnv, { WEALFLOW_STATE_DIR: mkdtempSync(join(STATE_DIR, 'stdio-')) }, env);
  const child = endFileIfServerFails(spawn(process.execPath, ['src/server.ts'], { env: childEnv, cwd: PACKAGE_ROOT, stdio: ['pipe', 'pipe', 'pipe'] }));
  let stderr = '';
  let buffer = '';
  const pending = new Map<number, (message: RpcAnswer) => void>();
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => { stderr += chunk; });
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    buffer += chunk;
    let index: number;
    while ((index = buffer.indexOf('\n')) !== -1) {
      const message = JSON.parse(buffer.slice(0, index)) as RpcAnswer & { id?: number };
      buffer = buffer.slice(index + 1);
      if (typeof message.id === 'number') pending.get(message.id)?.(message);
    }
  });
  let nextId = 0;
  const request = (method: string, params?: unknown): Promise<RpcAnswer> => {
    const id = ++nextId;
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    return new Promise((resolve) => pending.set(id, resolve));
  };
  try {
    await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
    const answers: RpcAnswer[] = [];
    for (const args of calls) answers.push(await request('tools/call', { name: 'client_values', arguments: args }));
    return { answers, stderr };
  } finally {
    child.kill();
  }
};

// Every value and name the fixtures hold, as they could be printed.
const SECRETS = ['Wei', 'Chen', 'Avery', 'Example', 'Casey', '81,640', '81640', '50,000', '50000', '45,500', '48,000', '$', A_SIN, A_SIN_SPACED, A_SIN_COMMAS, A_SIN_UNDERSCORES, A_SIN_BOXES, A_SIN_WIDE, A_SIN_ODD];

test('over stdio in demo mode the answer comes back, the CRM is never called and stderr holds no value', async () => {
  const crm = await startFakeCrm();
  try {
    const { answers, stderr } = await overStdio({ WEALFLOW_API_URL: crm.url, WEALFLOW_MCP_DEMO: '1' }, [
      { client: 'Wei Chen', year: '2025', line: 'net income' },
      { client: 'Wei Chen', year: 2025, line: 'net income' },
    ]);
    for (const answer of answers) {
      const found = clientAnswer(JSON.parse(answer.result?.content[0].text ?? '{}') as ClientValuesAnswer);
      assert.deepEqual(brief(found.rows), ['NOA 2025 23600 Net income: $81,640 checked']);
    }
    assert.deepEqual(crm.requests, [], 'demo mode never calls the CRM');
    for (const secret of SECRETS) assert.ok(!stderr.includes(secret), `stderr holds ${secret.includes('454') ? 'a SIN' : secret}`);
  } finally {
    await crm.close();
  }
});

test('over stdio with the CRM, values and the SIN stay out of stderr, and a bad year is a plain tool error', async () => {
  const crm = await startFakeCrm();
  try {
    const { answers, stderr } = await overStdio({ WEALFLOW_API_URL: crm.url }, [
      { client: 'Avery' },
      { client: 'Avery', year: 'next decade' },
      { client: 'Casey' },
      { client: 'Casey', line: 'SIN' },
    ]);
    // #1322: the SIN forms the mask once missed never leave on stdout either, and a SIN asked gets one sentence
    const casey = clientAnswer(JSON.parse(answers[2].result?.content[0].text ?? '{}') as ClientValuesAnswer);
    assert.deepEqual(brief(casey.rows).sort(), [
      'T1 2025 - Identification notes boxes: Hidden: looks like a SIN held',
      'T1 2025 - Identification notes odd: Hidden: looks like a SIN held',
      'T1 2025 - Identification notes wide: Hidden: looks like a SIN held',
      'T1 2025 10100 Employment income: $40,000 held',
    ]);
    for (const answer of answers.slice(2)) {
      const text = JSON.stringify(answer).normalize('NFKC').replace(/[^0-9]/g, '');
      assert.ok(!text.includes(A_SIN), 'no SIN digits on stdout');
    }
    assert.deepEqual(JSON.parse(answers[3].result?.content[0].text ?? '{}'), { found: 'sin', message: 'A SIN is never given in the chat.' });
    const all = clientAnswer(JSON.parse(answers[0].result?.content[0].text ?? '{}') as ClientValuesAnswer);
    assert.ok(all.rows.length > 0);
    assert.ok(answers[1].error !== undefined || /four-digit/.test(JSON.stringify(answers[1].result)), JSON.stringify(answers[1]));
    for (const secret of SECRETS) assert.ok(!stderr.includes(secret), `stderr holds ${secret.includes('454') ? 'a SIN' : secret}`);
    assert.deepEqual(crm.sinValuesServed, []);
  } finally {
    await crm.close();
  }
});
