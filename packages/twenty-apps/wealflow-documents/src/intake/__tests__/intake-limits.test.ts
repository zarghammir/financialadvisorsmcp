import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  buildIntakeApplicationVariables,
  INTAKE_LIMIT_DEFAULTS,
  INTAKE_LIMIT_VARIABLE_NAMES,
  readIntakeLimits,
} from '../intake-limits.ts';

describe('intake limits', () => {
  it('defaults to WealFlow main’s numbers', () => {
    assert.deepEqual(readIntakeLimits({}), {
      maxFileBytes: 52_428_800,
      maxFilesPerWindow: 10,
      filesWindowSeconds: 60,
      maxPdfPages: 300,
      maxImagePixels: 50_000_000,
    });
  });

  it('takes a configured positive whole number', () => {
    const limits = readIntakeLimits({ [INTAKE_LIMIT_VARIABLE_NAMES.maxFilesPerWindow]: '20' });
    assert.equal(limits.maxFilesPerWindow, 20);
  });

  it('falls back to the default for an empty, zero, negative or malformed value', () => {
    for (const value of ['', '0', '-5', '1e9', '12.5', 'abc', ' ']) {
      const limits = readIntakeLimits({ [INTAKE_LIMIT_VARIABLE_NAMES.maxFileBytes]: value });
      assert.equal(limits.maxFileBytes, INTAKE_LIMIT_DEFAULTS.maxFileBytes, `value ${JSON.stringify(value)}`);
    }
  });

  it('declares every limit as a workspace variable, so no person can raise their own', () => {
    const applicationVariables = buildIntakeApplicationVariables('NUMBER');
    const variables = Object.values(applicationVariables);
    assert.equal(variables.length, Object.keys(INTAKE_LIMIT_DEFAULTS).length);
    for (const variable of variables) {
      assert.equal(variable.scope, 'WORKSPACE');
      assert.equal(variable.isSecret, false);
      assert.equal(variable.type, 'NUMBER');
    }
    assert.equal(
      applicationVariables[INTAKE_LIMIT_VARIABLE_NAMES.maxFileBytes].value,
      INTAKE_LIMIT_DEFAULTS.maxFileBytes,
    );
  });
});
