import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';

import { modelBody } from '../call-model.ts';
import { documentBlock, documentWords, type DocumentWords } from '../document-words.ts';
import { answerSchema, EXTRACTABLE_FAMILIES, type FamilySchema, familySchema, SCHEMA_PACK } from '../schema-pack.ts';
import { type JsonSchema, validateJson } from '../validate-json.ts';
import { SYNTHETIC_NOA_ANSWER, SYNTHETIC_NOA_PAGES } from './synthetic-noa.ts';
import { SYNTHETIC_T1_ANSWER, SYNTHETIC_T1_PAGES } from './synthetic-t1.ts';
import { SYNTHETIC_T2_ANSWER } from './synthetic-t2.ts';

const T1 = answerSchema(SCHEMA_PACK.T1);
const NOA = answerSchema(SCHEMA_PACK.NOA);
const T2 = answerSchema(SCHEMA_PACK.T2);

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

const familyPin = (family: FamilySchema): string => {
  const { instructions, maxOutputTokens, subject, answerName, fieldPrefix } = family;
  // #833: whether the form always prints a field is the app's own, never sent to the model; so is
  // a field's own label line (the team’s ruling of 11-14 on a repeated amount), and the name the review shows (ruling B)
  const singleFields = family.singleFields.map(({ alwaysPrinted: _alwaysPrinted, ownLine: _ownLine, label: _label, ...field }) => field);
  return JSON.stringify({ schema: answerSchema(family), instructions, singleFields, maxOutputTokens, subject, answerName, fieldPrefix });
};

// the whole request a synthetic document makes, measured at 169c596f9 before #522 shared page selection
// #870 added the fixed seed and nothing else: the pins below are the request without it
const SEED = '"temperature":0,"random_seed":0,';
const bodyPin = (family: FamilySchema, pages: Parameters<typeof documentWords>[0]): string => {
  const body = JSON.stringify(
    modelBody({ model: 'mistral-small-latest', family, documentBlock: documentBlock(documentWords(pages) as DocumentWords, 'qwertyasdfgh') }),
  );
  assert.equal(body.split(SEED).length, 2);
  return body.replace(SEED, '"temperature":0,');
};

const objects = (schema: JsonSchema, found: JsonSchema[] = []): JsonSchema[] => {
  if (schema.type === 'object') found.push(schema);
  Object.values(schema.properties ?? {}).forEach((child) => objects(child, found));
  if (schema.items !== undefined) objects(schema.items, found);
  return found;
};

describe('the T1 answer format', () => {
  it('is strict: every object closed, every property required, no nulls or bounds', () => {
    for (const object of objects(T1)) {
      assert.equal(object.additionalProperties, false);
      assert.deepEqual([...(object.required ?? [])].sort(), Object.keys(object.properties ?? {}).sort());
    }
    const text = JSON.stringify(T1);
    for (const word of ['"null"', 'minimum', 'maximum', 'minItems', 'maxItems', 'pattern']) {
      assert.equal(text.includes(word), false, word);
    }
  });

  it('never asks for the SIN', () => {
    assert.equal(/\bsin\b|social/i.test(JSON.stringify(Object.keys(T1.properties ?? {}))), false);
    assert.equal(
      SCHEMA_PACK.T1.singleFields.some((field) => /sin/i.test(field.key)),
      false,
    );
  });

  it('takes the synthetic answer and names what is wrong with a bad one by path, never by value', () => {
    assert.deepEqual(validateJson(SYNTHETIC_T1_ANSWER, T1), []);
    const missing = { ...SYNTHETIC_T1_ANSWER } as Record<string, unknown>;
    delete missing.email;
    assert.deepEqual(validateJson(missing, T1), ['$.email: missing']);
    assert.deepEqual(validateJson({ ...SYNTHETIC_T1_ANSWER, social_insurance_number: 'x' }, T1), ['$: an unexpected key']);
    const badLine = { ...SYNTHETIC_T1_ANSWER, lines: [{ ...SYNTHETIC_T1_ANSWER.lines[0], line_code: 10100 }] };
    assert.deepEqual(validateJson(badLine, T1), ['$.lines[0].line_code: not string']);
    assert.deepEqual(validateJson('Avery', T1), ['$: not object']);
    assert.deepEqual(validateJson({ ...SYNTHETIC_T1_ANSWER, tax_year: { ...SYNTHETIC_T1_ANSWER.tax_year, confidence: Number.NaN } }, T1), [
      '$.tax_year.confidence: not number',
    ]);
  });

  // #524 changed the shared pack (hasLines became lines): what T1 sends the model is byte for byte
  // what #523 merged at 1be27316b
  it('is what #523 merged: the same request, schema and caps', () => {
    const { instructions, maxOutputTokens, subject, answerName, fieldPrefix } = SCHEMA_PACK.T1;
    // #818's alwaysPrinted says what an empty answer means here: it is never sent, so not pinned
    const singleFields = SCHEMA_PACK.T1.singleFields.map(({ key, fieldName, kind, description }) => ({ key, fieldName, kind, description }));
    const pinned = JSON.stringify({ schema: T1, instructions, singleFields, maxOutputTokens, subject, answerName, fieldPrefix });
    assert.equal(pinned.length, 4167);
    assert.equal(sha256(pinned), '725dd5379c5f38e2690aa9775cb17afc7df600cb19210413fc94a09790489b5a');
  });

  it('sends a synthetic T1 byte for byte as before #522', () => {
    const body = bodyPin(SCHEMA_PACK.T1, SYNTHETIC_T1_PAGES);
    assert.equal(body.length, 5247);
    assert.equal(sha256(body), '517f1962cca8607fefdc11c84e2961dfce4d737f999f4dfc342ce5ffb33d6832');
    assert.equal(SCHEMA_PACK.T1.pagesToSend, undefined);
  });

  it('reads T1, the NOA and T2', () => {
    assert.deepEqual(EXTRACTABLE_FAMILIES, ['T1', 'NOA', 'T2', 'TAX_FORM', 'CORPORATE_FINANCIALS']);
    assert.equal(familySchema('T1')?.fieldPrefix, 't1');
    assert.equal(familySchema('NOA')?.fieldPrefix, 'noa');
    assert.equal(familySchema('T2')?.fieldPrefix, 't2_schedule_50');
    assert.equal(familySchema('UNKNOWN'), undefined);
    assert.equal(familySchema('toString'), undefined);
  });
});

describe('the NOA answer format', () => {
  it('is strict: every object closed, every property required, no nulls or bounds', () => {
    for (const object of objects(NOA)) {
      assert.equal(object.additionalProperties, false);
      assert.deepEqual([...(object.required ?? [])].sort(), Object.keys(object.properties ?? {}).sort());
    }
    const text = JSON.stringify(NOA);
    for (const word of ['"null"', 'minimum', 'maximum', 'minItems', 'maxItems', 'pattern']) {
      assert.equal(text.includes(word), false, word);
    }
  });

  it('never asks for the SIN', () => {
    assert.equal(/\bsin\b|social/i.test(JSON.stringify(Object.keys(NOA.properties ?? {}))), false);
    assert.equal(
      SCHEMA_PACK.NOA.singleFields.some((field) => /sin/i.test(field.key)),
      false,
    );
  });

  it('asks for main’s fields and every printed row, with main’s answer cap', () => {
    assert.deepEqual(
      SCHEMA_PACK.NOA.singleFields.map((field) => field.key),
      ['kind', 'tax_year', 'taxpayer_name', 'total_income', 'net_income', 'taxable_income', 'refund', 'rrsp_deduction_limit'],
    );
    assert.deepEqual(Object.keys(NOA.properties?.lines?.items?.properties ?? {}), [
      'section',
      'line_code',
      'item',
      'description',
      'amount',
      'cr_dr',
      'confidence',
    ]);
    // main's extract/noa.py MAX_TOKENS
    assert.equal(SCHEMA_PACK.NOA.maxOutputTokens, 16_000);
  });

  it('takes the synthetic answer and names a bad row cell by path', () => {
    assert.deepEqual(validateJson(SYNTHETIC_NOA_ANSWER, NOA), []);
    const badRow = { ...SYNTHETIC_NOA_ANSWER, lines: [{ ...SYNTHETIC_NOA_ANSWER.lines[0], amount: { raw_text: 62000 } }] };
    assert.deepEqual(validateJson(badRow, NOA), ['$.lines[0].amount.word_ids: missing', '$.lines[0].amount.raw_text: not string']);
  });

  // #522 changed the shared pack and the extractor (page selection): the NOA is what #524 merged
  it('is what #524 merged: the same schema, request and caps', () => {
    const pinned = familyPin(SCHEMA_PACK.NOA);
    assert.equal(pinned.length, 9063);
    assert.equal(sha256(pinned), 'd293dbc03fddbb19e45942cc3b00809326b628a7e3ebe8e8229227ac5845fde7');
    const body = bodyPin(SCHEMA_PACK.NOA, SYNTHETIC_NOA_PAGES);
    assert.equal(body.length, 9831);
    assert.equal(sha256(body), '16d7be692906f05844193414ef430f4cd4fef9bc427555625da76524cb7fb8fb');
    assert.equal(SCHEMA_PACK.NOA.pagesToSend, undefined);
  });
});

describe('the T2 answer format', () => {
  it('is strict: every object closed, every property required, no nulls or bounds', () => {
    for (const object of objects(T2)) {
      assert.equal(object.additionalProperties, false);
      assert.deepEqual([...(object.required ?? [])].sort(), Object.keys(object.properties ?? {}).sort());
    }
    const text = JSON.stringify(T2);
    for (const word of ['"null"', 'minimum', 'maximum', 'minItems', 'maxItems', 'pattern']) {
      assert.equal(text.includes(word), false, word);
    }
  });

  // main's schema has a party's SIN (line 300); this app never asks for one
  it('never asks for the SIN', () => {
    const keys = [...Object.keys(T2.properties ?? {}), ...Object.keys(T2.properties?.parties?.items?.properties ?? {})];
    assert.equal(keys.some((key) => /\bsin\b|social/i.test(key)), false);
    // "business" holds the letters, so the key is matched as a word
    assert.equal(SCHEMA_PACK.T2.singleFields.some((field) => /(^|_)sin(_|$)|social/i.test(field.key)), false);
  });

  it('asks for main’s T2Schedule50Extraction fields with main’s answer cap', () => {
    assert.deepEqual(Object.keys(T2.properties ?? {}), ['legal_name', 'business_number', 'tax_year_end', 'parties']);
    assert.deepEqual(Object.keys(T2.properties?.parties?.items?.properties ?? {}), [
      'raw_name',
      'share_pct',
      'share_class',
      'business_number',
      'confidence',
    ]);
    assert.deepEqual(T2.properties?.parties?.items?.properties?.share_class?.enum, ['common', 'preferred', '']);
    // main's extract/t2_schedule_50.py MAX_TOKENS
    assert.equal(SCHEMA_PACK.T2.maxOutputTokens, 7_000);
    assert.equal(SCHEMA_PACK.T2.subject, 'COMPANY');
  });

  it('takes the synthetic answer, and names a class that is not one by path, never by value', () => {
    assert.deepEqual(validateJson(SYNTHETIC_T2_ANSWER, T2), []);
    const badClass = { ...SYNTHETIC_T2_ANSWER, parties: [{ ...SYNTHETIC_T2_ANSWER.parties[0], share_class: 'Common' }] };
    assert.deepEqual(validateJson(badClass, T2), ['$.parties[0].share_class: not an allowed value']);
  });
});
