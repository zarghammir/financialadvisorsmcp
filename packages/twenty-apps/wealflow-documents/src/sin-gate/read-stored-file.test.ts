import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { readStoredFile, type StoredFileFetch } from './gate.ts';

const SERVER_URL = 'http://127.0.0.1:3000';

type Sent = { url: string; method: string; headers: Record<string, string> };

const recorder = (status: number, body = 'abcdefgh') => {
  const sent: Sent[] = [];
  let cancelled = false;
  const fetchFile: StoredFileFetch = async (url, init) => {
    sent.push({ url: url.href, method: init.method, headers: init.headers });
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => controller.enqueue(new TextEncoder().encode(body)),
      cancel: () => {
        cancelled = true;
      },
    });
    return new Response(stream, { status, headers: { 'content-length': String(body.length) } });
  };
  return { sent, fetchFile, wasCancelled: () => cancelled };
};

describe('reading a stored file, the one inbound read', () => {
  let savedServerUrl: string | undefined;
  beforeEach(() => {
    savedServerUrl = process.env.TWENTY_API_URL;
    process.env.TWENTY_API_URL = SERVER_URL;
  });
  afterEach(() => {
    if (savedServerUrl === undefined) delete process.env.TWENTY_API_URL;
    else process.env.TWENTY_API_URL = savedServerUrl;
  });

  it('resolves a relative url on Twenty, asks a range, sends no auth header, reads only the bound', async () => {
    const { sent, fetchFile } = recorder(200);

    const head = await readStoredFile('/file/FilesField/f1?token=t', 4, fetchFile);

    assert.deepEqual(sent, [
      { url: `${SERVER_URL}/file/FilesField/f1?token=t`, method: 'GET', headers: { Range: 'bytes=0-3' } },
    ]);
    assert.equal(new TextDecoder().decode(head.head), 'abcd');
    assert.equal(head.sizeInBytes, 8);
  });

  it('takes a partial answer as good', async () => {
    const { fetchFile } = recorder(206);
    assert.equal((await readStoredFile('/file/x', 2, fetchFile)).head.length, 2);
  });

  it('cancels the body and throws on any other answer', async () => {
    for (const status of [301, 403, 404, 500]) {
      const { fetchFile, wasCancelled } = recorder(status);
      await assert.rejects(readStoredFile('/file/x', 2, fetchFile), new RegExp(`answered ${status}`));
      assert.equal(wasCancelled(), true);
    }
  });

  it('names a SERVER_URL ending in a slash, which makes every file url start //file/, and sends nothing', async () => {
    const { sent, fetchFile } = recorder(200);
    await assert.rejects(
      readStoredFile(`${SERVER_URL}//file/FilesField/f1?token=t`, 2, fetchFile),
      /doubled slash: SERVER_URL must not end with \//,
    );
    assert.deepEqual(sent, []);
  });

  it('refuses an empty url, another host, another path, and a missing server url, sending nothing', async () => {
    const { sent, fetchFile } = recorder(200);
    await assert.rejects(readStoredFile('', 2, fetchFile), /the file has no url/);
    for (const url of [
      'https://elsewhere.example/file/x',
      'http://127.0.0.1:3001/file/x',
      '//elsewhere.example/file/x',
      '/rest/people',
      '/file/../graphql',
    ]) {
      await assert.rejects(readStoredFile(url, 2, fetchFile), /not on the Twenty file store/, url);
    }
    delete process.env.TWENTY_API_URL;
    await assert.rejects(readStoredFile('/file/x', 2, fetchFile), /TWENTY_API_URL is not set/);
    assert.deepEqual(sent, []);
  });
});
