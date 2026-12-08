import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

// The v0.1 schema pack (#512, PR 1): the files are stored in this app, versioned and synthetic.
// What these tests stop: a file that is not JSON, a catalog row with no schema field, a repeated
// id, a synthetic example naming a field the catalog lacks, a version that disagrees with its
// folder, and personal data (a SIN, an email, a phone number, a postal code) in any file.

const VERSION = '0.1';
const PACK = fileURLToPath(new URL(`../../../schema-pack/v${VERSION}/`, import.meta.url));

const read = (path: string): string => readFileSync(join(PACK, path), 'utf8');
const json = (path: string): any => JSON.parse(read(path));

// A CSV reader that keeps a quoted comma inside its cell.
const csv = (text: string): Record<string, string>[] => {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cell);
      cell = '';
      if (row.some((value) => value !== '')) rows.push(row);
      row = [];
    } else cell += c;
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  const [head, ...body] = rows;
  return body.map((values) => Object.fromEntries(head.map((name, i) => [name, values[i] ?? ''])));
};

const files = (folder: string): string[] =>
  readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });

const DOCUMENT_TYPES = ['t1', 't2', 'noa', 'cra_tax_account_statement', 'corporate_financial_statements'];

describe('schema pack v0.1 files', () => {
  const catalog = csv(read('FIELD_CATALOG.csv'));

  it('every schema file is JSON with the pack version in its id', () => {
    for (const type of DOCUMENT_TYPES) {
      const schema = json(`schemas/${type}.json`);
      assert.equal(schema.schema_id, `wealflow.${type}.v${VERSION}`);
      assert.ok(Array.isArray(schema.fields) && schema.fields.length > 0, `${type} has fields`);
    }
    assert.ok(json('schemas/extracted_facts_contract.schema.json').$schema);
  });

  it('the folder, the README and the example all say the same version', () => {
    assert.match(read('README.md'), new RegExp(`v${VERSION.replace('.', '\\.')}`));
    assert.equal(json('examples/synthetic_t2_output.json').schema_version, VERSION);
  });

  it('every catalog id is unique and has a field in its own schema', () => {
    const ids = catalog.map((row) => row.id);
    assert.equal(new Set(ids).size, ids.length, 'a catalog id is repeated');
    for (const row of catalog) {
      assert.ok(DOCUMENT_TYPES.includes(row.document_type), `${row.id}: unknown document_type ${row.document_type}`);
      const fields: { id: string }[] = json(`schemas/${row.document_type}.json`).fields;
      assert.ok(
        fields.some((field) => field.id === row.id),
        `${row.id} is in the catalog but not in schemas/${row.document_type}.json`,
      );
    }
  });

  it('every schema field is in the catalog', () => {
    const ids = new Set(catalog.map((row) => row.id));
    for (const type of DOCUMENT_TYPES) {
      for (const field of json(`schemas/${type}.json`).fields as { id: string }[]) {
        assert.ok(ids.has(field.id), `${field.id} is in schemas/${type}.json but not in the catalog`);
      }
    }
  });

  it('the example is synthetic and names only catalog fields', () => {
    const example = json('examples/synthetic_t2_output.json');
    assert.match(example.document.document_id, /^synthetic-/);
    const ids = new Set(catalog.map((row) => row.id));
    assert.ok(example.facts.length > 0);
    for (const fact of example.facts) {
      assert.match(fact.fact_id, /^synthetic-/);
      assert.ok(ids.has(fact.field_id), `the example names ${fact.field_id}, which the catalog lacks`);
    }
  });

  it('no file holds a SIN, an email, a phone number or a postal code', () => {
    const SIN = /(?<![\d,.])\d{3}[ -]?\d{3}[ -]?\d{3}(?![\d,.])/;
    const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
    const PHONE = /\(?\d{3}\)?[ -]\d{3}-\d{4}/;
    const POSTAL = /\b[A-Z]\d[A-Z] ?\d[A-Z]\d\b/;
    for (const path of files(PACK)) {
      const text = readFileSync(path, 'utf8');
      for (const [name, pattern] of [['SIN', SIN], ['email', EMAIL], ['phone', PHONE], ['postal code', POSTAL]] as const) {
        assert.ok(!pattern.test(text), `${path} holds a ${name}`);
      }
    }
  });
});
