import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  compareOrgNames,
  foldName,
  fuzzyAllowance,
  ORG_NAME_RESULTS,
  ORG_SUFFIXES,
  orgName,
  osaDistance,
} from '../company-name.ts';

// Made-up company names. Ported from main's matching/names.py (WF-60), with #607's "limitee".
describe('company name forms (#621)', () => {
  it('folds accents and case; hyphens and apostrophes join, other punctuation splits', () => {
    assert.deepEqual(foldName('Érable-Nord Holdings, Ltée.'), ['erablenord', 'holdings', 'ltee']);
    assert.deepEqual(foldName("O'Brien & Sons"), ['obrien', 'sons']);
    assert.deepEqual(foldName('Straße Bau'), ['strasse', 'bau']);
  });

  it('drops legal-form words at the end, so Ltd, Inc and Limited are one company', () => {
    // "Co" and "LLC" are never glued, so only the word drop removes them.
    for (const name of [
      'Maple Ridge Holdings Ltd.',
      'MAPLE RIDGE HOLDINGS INC',
      'Maple Ridge Holdings Limited',
      'Maple Ridge Holdings Co.',
      'Maple Ridge Holdings LLC',
      'maple ridge holdings',
    ]) {
      assert.equal(orgName(name), 'mapleridgeholdings', name);
    }
  });

  it('drops "Limitée" and "Ltée" (#607: limitee was missing on main)', () => {
    assert.ok(ORG_SUFFIXES.has('limitee'));
    assert.equal(orgName('Les Placements Érable Limitée'), 'lesplacementserable');
    assert.equal(orgName('Les Placements Érable Ltée'), 'lesplacementserable');
    assert.equal(compareOrgNames('Les Placements Érable Limitée', 'Les Placements Erable Inc.'), ORG_NAME_RESULTS.FULL);
  });

  it('strips a suffix that OCR glued to the word before', () => {
    assert.equal(orgName('Cedarline HoldingsInc.'), 'cedarlineholdings');
    assert.equal(orgName('CedarlineHoldingsLtd'), 'cedarlineholdings');
    assert.equal(orgName('Placements ÉrableLimitée'), 'placementserable');
  });

  it('never strips a glued "co", and never strips a whole name down to nothing', () => {
    assert.equal(orgName('Morocco'), 'morocco');
    assert.equal(orgName('Disco'), 'disco');
    assert.equal(orgName('Inc'), 'inc');
    assert.equal(orgName('Corp Inc'), 'corp');
  });

  it('keeps a legal-form word that is not at the end', () => {
    assert.equal(orgName('Limited Editions Press'), 'limitededitionspress');
  });

  it('counts edits like main: insert, delete, substitute and an adjacent swap', () => {
    assert.equal(osaDistance('holdings', 'holdings'), 0);
    assert.equal(osaDistance('holdings', 'ho1dings'), 1);
    assert.equal(osaDistance('holdings', 'hodlings'), 1);
    assert.equal(osaDistance('abc', ''), 3);
    assert.deepEqual([7, 8, 13, 14].map(fuzzyAllowance), [0, 1, 1, 2]);
  });

  it('compares: equal, a near miss, different, or nothing to compare', () => {
    assert.equal(compareOrgNames('Northwind Ventures Inc.', 'NORTHWIND VENTURES LTD'), ORG_NAME_RESULTS.FULL);
    assert.equal(compareOrgNames('Northwind Ventures Inc.', 'Northwlnd Ventures Inc.'), ORG_NAME_RESULTS.FUZZY);
    assert.equal(compareOrgNames('Northwind Ventures Inc.', 'Southwind Ventures Inc.'), ORG_NAME_RESULTS.FUZZY);
    assert.equal(compareOrgNames('Northwind Ventures Inc.', 'Bluewater Trading Inc.'), ORG_NAME_RESULTS.DIFFERS);
    assert.equal(compareOrgNames('', 'Bluewater Trading Inc.'), ORG_NAME_RESULTS.NO_SIGNAL);
    assert.equal(compareOrgNames('Inc.', 'Bluewater Trading Inc.'), ORG_NAME_RESULTS.DIFFERS);
  });

  it('allows no near miss under 8 characters', () => {
    assert.equal(compareOrgNames('Acme Inc', 'Acne Inc'), ORG_NAME_RESULTS.DIFFERS);
  });
});
