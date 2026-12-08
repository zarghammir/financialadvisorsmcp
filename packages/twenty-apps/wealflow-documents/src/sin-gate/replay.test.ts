import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { loadRecording, type Recording, replayNetwork } from './replay.ts';

const OCR_URL = 'https://api.us.mistral.ai/v1/ocr';

const recording = (body: string): Recording => ({
  destination: 'mistral',
  method: 'POST',
  path: '/v1/ocr',
  status: 200,
  body,
});

describe('replayNetwork', () => {
  it('answers each recording once, in order', async () => {
    const network = replayNetwork([recording('first'), recording('second')]);
    const init = { method: 'POST' as const, headers: {}, body: '{}' };
    assert.equal(await (await network(OCR_URL, init)).text(), 'first');
    assert.equal(await (await network(OCR_URL, init)).text(), 'second');
    assert.equal(network.unused(), 0);
    await assert.rejects(network(OCR_URL, init), /no recording left/);
  });

  it('refuses a path or a method it has no recording for', async () => {
    const network = replayNetwork([recording('first')]);
    await assert.rejects(network('https://api.us.mistral.ai/v1/chat/completions', { method: 'POST', headers: {} }));
    await assert.rejects(network(OCR_URL, { method: 'GET', headers: {} }));
    assert.equal(network.unused(), 1);
  });
});

describe('loadRecording', () => {
  it('reads fixtures/<destination>/<path>/<name>.json', () => {
    const root = mkdtempSync(join(tmpdir(), 'wf-replay-'));
    try {
      mkdirSync(join(root, 'mistral', 'v1', 'ocr'), { recursive: true });
      const file = { method: 'POST', status: 200, body: { pages: [] } };
      writeFileSync(join(root, 'mistral', 'v1', 'ocr', 'synthetic-t1.json'), JSON.stringify(file));
      assert.deepEqual(loadRecording('mistral', '/v1/ocr', 'synthetic-t1', root), {
        ...recording('{"pages":[]}'),
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses a name or path that could leave the fixtures folder', () => {
    assert.throws(() => loadRecording('mistral', '/v1/ocr', '../secret'), /outside the fixtures/);
    assert.throws(() => loadRecording('mistral', '/v1/../../etc', 'a'), /outside the fixtures/);
  });
});
