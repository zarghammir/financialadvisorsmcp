import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { readBoundedHead } from '../read-bounded-head.ts';
import { makeCountingResponse } from './fixtures.ts';

const HEAD_BYTES = 256 * 1024;

describe('readBoundedHead', () => {
  it('stops pulling at the bound when the server ignores the range and sends 1 GB', async () => {
    const gigabyte = 1024 * 1024 * 1024;
    const { response, pulledBytes } = makeCountingResponse(gigabyte, {
      headers: { 'content-length': String(gigabyte) },
    });
    const { head, sizeInBytes } = await readBoundedHead(response, HEAD_BYTES);
    assert.equal(head.length, HEAD_BYTES);
    assert.equal(sizeInBytes, gigabyte);
    assert.ok(pulledBytes() <= HEAD_BYTES + 64 * 1024, `pulled ${pulledBytes()} bytes`);
  });

  it('takes the whole size from Content-Range on a partial response', async () => {
    const { response } = makeCountingResponse(HEAD_BYTES, {
      status: 206,
      headers: { 'content-range': `bytes 0-${HEAD_BYTES - 1}/987654321` },
    });
    const { sizeInBytes } = await readBoundedHead(response, HEAD_BYTES);
    assert.equal(sizeInBytes, 987_654_321);
  });

  it('reports no size when the server gives none, so the gate can refuse', async () => {
    const { response } = makeCountingResponse(1000, { status: 206 });
    const { head, sizeInBytes } = await readBoundedHead(response, HEAD_BYTES);
    assert.equal(head.length, 1000);
    assert.equal(sizeInBytes, undefined);
  });
});
