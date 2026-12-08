import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { type StoredFileVerdict } from '../check-stored-file.ts';
import { statusUpdateForVerdict } from '../status-update-for-verdict.ts';

const REJECTED: StoredFileVerdict = {
  accepted: false,
  reason: 'empty',
  message: 'This file is empty.',
};
const ACCEPTED: StoredFileVerdict = { accepted: true, kind: 'pdf' };

describe('statusUpdateForVerdict', () => {
  it('marks a rejected file REJECTED with its plain reason, whatever the client set', () => {
    for (const status of ['UPLOADED', 'PROCESSING', 'READY', null]) {
      assert.deepEqual(statusUpdateForVerdict({ status, failureReason: null }, REJECTED), {
        status: 'REJECTED',
        failureReason: 'This file is empty.',
      });
    }
  });

  it('writes nothing when the record already shows the verdict, which ends the trigger loop', () => {
    assert.equal(
      statusUpdateForVerdict({ status: 'REJECTED', failureReason: 'This file is empty.' }, REJECTED),
      undefined,
    );
    assert.equal(statusUpdateForVerdict({ status: 'UPLOADED', failureReason: null }, ACCEPTED), undefined);
  });

  it('puts a client’s edit back: REJECTED changed to UPLOADED is rejected again', () => {
    assert.deepEqual(
      statusUpdateForVerdict({ status: 'UPLOADED', failureReason: null }, REJECTED)?.status,
      'REJECTED',
    );
  });

  it('starts over when a good file replaces a rejected one', () => {
    assert.deepEqual(
      statusUpdateForVerdict({ status: 'REJECTED', failureReason: 'This file is empty.' }, ACCEPTED),
      { status: 'UPLOADED', failureReason: null },
    );
  });

  it('leaves the pipeline’s own statuses alone for an accepted file', () => {
    for (const status of ['PROCESSING', 'READY', 'FAILED']) {
      assert.equal(statusUpdateForVerdict({ status, failureReason: null }, ACCEPTED), undefined);
    }
  });
});
