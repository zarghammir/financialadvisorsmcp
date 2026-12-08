import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { amountCents, blankForm, blankWords } from '../blank-forms.ts';

describe('the numbers CRA prints on its blank forms (#865)', () => {
  it('reads an amount in cents however its cents are printed', () => {
    assert.equal(amountCents(['47,937.00']), 4793700);
    assert.equal(amountCents(['47,937']), 4793700);
    assert.equal(amountCents(['47,937', '00']), 4793700);
    assert.equal(amountCents(['52', '000,00']), 5200000);
    assert.equal(amountCents(['7.7']), 770);
    assert.equal(amountCents(['0']), 0);
    assert.equal(amountCents(['9'.repeat(13)]), undefined);
  });

  it('holds a form by its footer number and edition year', () => {
    const blank = blankForm('5010-C', 2024);
    assert.ok(blank !== undefined);
    assert.ok(blank.amounts.has(4793700));
    assert.ok(blank.labels.get(1258000)?.some((words) => words.has('basic') && words.has('personal')));
    assert.equal(blankForm('5010-C', 2019), undefined);
    assert.equal(blankForm('T2125', 2024), undefined);
  });

  it('keeps no line code, year or line reference as an amount', () => {
    const blank = blankForm('5010-R', 2024);
    assert.ok(blank !== undefined);
    // "line 22215", "December 31, 2024", "Line 50"
    for (const cents of [2221500, 202400, 5000]) assert.ok(!blank.amounts.has(cents), String(cents));
  });

  it('a label’s words drop marks, digits and short words', () => {
    assert.deepEqual(blankWords('(maximum $838.00) of a common-law Élève'), ['maximum', 'commonlaw', 'eleve']);
  });
});
