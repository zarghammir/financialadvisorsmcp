import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { WaitingForBudgetError } from '../../sin-gate/spend.ts';
import {
  buildExtractApplicationVariables,
  DEFAULT_EXTRACT_MODEL,
  DEFAULT_MAX_INPUT_TOKENS,
  EXTRACT_MAX_INPUT_TOKENS_VARIABLE,
  EXTRACT_MODEL_VARIABLE,
  EXTRACT_PRICE_IN_VARIABLE,
  EXTRACT_PRICE_OUT_VARIABLE,
  readExtractModel,
  readExtractPrices,
  readMaxInputTokens,
  readNoaRowsMode,
  readT1LinesMode,
  NOA_ROWS_VARIABLE,
  T1_LINES_VARIABLE,
} from '../extract-config.ts';

describe('the reading-values settings', () => {
  it('declares the model as a setting with Mistral Small as its value, and no price', () => {
    const variables = buildExtractApplicationVariables('TEXT', 'NUMBER');
    assert.equal(variables[EXTRACT_MODEL_VARIABLE].value, DEFAULT_EXTRACT_MODEL);
    assert.equal('value' in variables[EXTRACT_PRICE_IN_VARIABLE], false);
    assert.equal('value' in variables[EXTRACT_PRICE_OUT_VARIABLE], false);
    for (const variable of Object.values(variables)) {
      assert.equal(variable.scope, 'WORKSPACE');
      assert.equal(variable.isSecret, false);
    }
  });

  it('reads no model when it is empty or not a model id', () => {
    assert.equal(readExtractModel({}), undefined);
    assert.equal(readExtractModel({ [EXTRACT_MODEL_VARIABLE]: '  ' }), undefined);
    assert.equal(readExtractModel({ [EXTRACT_MODEL_VARIABLE]: 'https://elsewhere/model' }), undefined);
    assert.equal(readExtractModel({ [EXTRACT_MODEL_VARIABLE]: ' mistral-small-latest ' }), 'mistral-small-latest');
  });

  it('waits for budget when a price is unset, zero or not a number', () => {
    for (const environment of [
      {},
      { [EXTRACT_PRICE_IN_VARIABLE]: '0.1' },
      { [EXTRACT_PRICE_IN_VARIABLE]: '0', [EXTRACT_PRICE_OUT_VARIABLE]: '0.3' },
      { [EXTRACT_PRICE_IN_VARIABLE]: 'cheap', [EXTRACT_PRICE_OUT_VARIABLE]: '0.3' },
    ]) {
      assert.throws(() => readExtractPrices(environment), WaitingForBudgetError);
    }
    assert.deepEqual(readExtractPrices({ [EXTRACT_PRICE_IN_VARIABLE]: '0.1', [EXTRACT_PRICE_OUT_VARIABLE]: '0.3' }), {
      usdPerMillionIn: 0.1,
      usdPerMillionOut: 0.3,
    });
  });

  it('falls back to the default longest document, never to no limit', () => {
    assert.equal(readMaxInputTokens({}), DEFAULT_MAX_INPUT_TOKENS);
    assert.equal(readMaxInputTokens({ [EXTRACT_MAX_INPUT_TOKENS_VARIABLE]: '-1' }), DEFAULT_MAX_INPUT_TOKENS);
    assert.equal(readMaxInputTokens({ [EXTRACT_MAX_INPUT_TOKENS_VARIABLE]: '0' }), DEFAULT_MAX_INPUT_TOKENS);
    assert.equal(readMaxInputTokens({ [EXTRACT_MAX_INPUT_TOKENS_VARIABLE]: '20000' }), 20_000);
  });

  // #879: the rules read a notice's rows unless ai or compare is set
  it('reads who reads a notice’s rows, rules unless ai or compare is set', () => {
    assert.equal(buildExtractApplicationVariables('TEXT', 'NUMBER')[NOA_ROWS_VARIABLE].value, 'rules');
    assert.equal(readNoaRowsMode({}), 'rules');
    for (const value of ['', 'rules', 'both', 'a i', 'ai compare']) assert.equal(readNoaRowsMode({ [NOA_ROWS_VARIABLE]: value }), 'rules', value);
    assert.equal(readNoaRowsMode({ [NOA_ROWS_VARIABLE]: ' AI ' }), 'ai');
    assert.equal(readNoaRowsMode({ [NOA_ROWS_VARIABLE]: 'compare' }), 'compare');
    // the T1's own setting says nothing about a notice
    assert.equal(readNoaRowsMode({ [T1_LINES_VARIABLE]: 'ai' }), 'rules');
  });

  // #650: ai is what a T1 always had; anything but the three reads as ai
  it('reads who reads a T1’s lines, ai unless rules or compare is set', () => {
    assert.equal(buildExtractApplicationVariables('TEXT', 'NUMBER')[T1_LINES_VARIABLE].value, 'rules');
    assert.equal(readT1LinesMode({}), 'ai');
    for (const value of ['', 'ai', 'both', 'rule', 'rules compare', 'AI ']) assert.equal(readT1LinesMode({ [T1_LINES_VARIABLE]: value }), 'ai', value);
    assert.equal(readT1LinesMode({ [T1_LINES_VARIABLE]: 'rules' }), 'rules');
    assert.equal(readT1LinesMode({ [T1_LINES_VARIABLE]: ' Compare ' }), 'compare');
  });
});
