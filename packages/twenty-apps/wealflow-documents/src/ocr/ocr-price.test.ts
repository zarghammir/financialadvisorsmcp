import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { WaitingForBudgetError } from '../sin-gate/spend.ts';
import { buildOcrApplicationVariables, OCR_PRICE_VARIABLE, readOcrUsdPerPage } from './ocr-price.ts';

describe('the OCR price a page', () => {
  it('is one workspace setting with no default, so no person can lower it', () => {
    const variable = buildOcrApplicationVariables('NUMBER')[OCR_PRICE_VARIABLE];
    assert.equal(variable.scope, 'WORKSPACE');
    assert.equal(variable.type, 'NUMBER');
    assert.equal('value' in variable, false);
  });

  it('reads a positive price, and waits for budget on anything else', () => {
    assert.equal(readOcrUsdPerPage({ [OCR_PRICE_VARIABLE]: ' 0.002 ' }), 0.002);
    for (const text of [undefined, '', '0', '-1', 'abc', 'Infinity']) {
      assert.throws(() => readOcrUsdPerPage({ [OCR_PRICE_VARIABLE]: text }), WaitingForBudgetError, String(text));
    }
  });
});
