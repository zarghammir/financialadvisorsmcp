import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  buildReaderApplicationVariables,
  DOCLING_SOCKET_VARIABLE,
  isReaderConfigured,
  READER_BATCH_VARIABLE,
  READER_SECRET_VARIABLE,
  READER_SOCKET_VARIABLE,
  readReaderConfig,
} from './reader-variables.ts';

const SECRET = 'k'.repeat(32);

describe('page reader settings', () => {
  it('declares settings as workspace variables, so no person can point the reader elsewhere', () => {
    const variables = buildReaderApplicationVariables('TEXT');
    assert.deepEqual(Object.keys(variables).sort(), [DOCLING_SOCKET_VARIABLE, READER_BATCH_VARIABLE, READER_SECRET_VARIABLE, READER_SOCKET_VARIABLE].sort());
    for (const variable of Object.values(variables)) {
      assert.equal(variable.scope, 'WORKSPACE');
      assert.equal(variable.type, 'TEXT');
    }
    assert.equal(variables[READER_SECRET_VARIABLE].isSecret, true);
    assert.equal('value' in variables[READER_SECRET_VARIABLE], false);
    assert.equal(variables[READER_SOCKET_VARIABLE].isSecret, false);
  });

  it('takes an absolute, plain, short path and a secret of 32 bytes', () => {
    const config = readReaderConfig({ [READER_SOCKET_VARIABLE]: '/tmp/wfr/s', [READER_SECRET_VARIABLE]: ` ${SECRET}\n` });
    assert.equal(config.socketPath, '/tmp/wfr/s');
    assert.equal(config.secret.toString(), SECRET);
  });

  it('takes a path of exactly 103 bytes', () => {
    const path = `/${'a'.repeat(102)}`;
    assert.equal(readReaderConfig({ [READER_SOCKET_VARIABLE]: path, [READER_SECRET_VARIABLE]: SECRET }).socketPath, path);
  });

  it('refuses a missing, relative, climbing, dotted, NUL or 104-byte path', () => {
    for (const path of [undefined, '', 'tmp/s', '/tmp/../s', '/tmp/./s', '/tmp/s\0x', `/${'a'.repeat(103)}`]) {
      assert.throws(
        () => readReaderConfig({ [READER_SOCKET_VARIABLE]: path, [READER_SECRET_VARIABLE]: SECRET }),
        /socket path/,
        JSON.stringify(path),
      );
    }
  });

  it('refuses a missing or short secret, and names no value', () => {
    for (const secret of [undefined, '', 'k'.repeat(31), `  ${'k'.repeat(31)}  `]) {
      assert.throws(
        () => readReaderConfig({ [READER_SOCKET_VARIABLE]: '/tmp/s', [READER_SECRET_VARIABLE]: secret }),
        (error: Error) => /secret shorter/.test(error.message) && !error.message.includes('kkkk'),
      );
    }
  });

  it('counts the reader as set up only when both are set, a value that is set but wrong included', () => {
    assert.equal(isReaderConfigured({}), false);
    assert.equal(isReaderConfigured({ [READER_SOCKET_VARIABLE]: '/tmp/s' }), false);
    assert.equal(isReaderConfigured({ [READER_SOCKET_VARIABLE]: '  ', [READER_SECRET_VARIABLE]: SECRET }), false);
    assert.equal(isReaderConfigured({ [READER_SOCKET_VARIABLE]: '/tmp/s', [READER_SECRET_VARIABLE]: SECRET }), true);
    assert.equal(isReaderConfigured({ [READER_SOCKET_VARIABLE]: 'relative', [READER_SECRET_VARIABLE]: 'short' }), true);
  });
});
