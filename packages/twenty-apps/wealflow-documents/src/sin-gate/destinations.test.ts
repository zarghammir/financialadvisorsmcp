import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { OCR_MODEL } from '../ocr/read-page-text.ts';
import { DESTINATIONS, MISTRAL_LIST_PRICES_USD, MISTRAL_OCR, mistralAllowsModel, resolveRoute } from './destinations.ts';
import { SinGateRefusedError } from './errors.ts';

const INLINE_PAGE = 'data:image/png;base64,iVBORw0KGgo=';
const checkBody = DESTINATIONS.mistral.checkBody;

// the OCR model by its one line, so a dated pin changes no test (#643)
const ocrBody = (document: unknown) => ({ model: MISTRAL_OCR.model, document });
const chatBody = (content: unknown, extra: object = {}) => ({
  model: 'mistral-small-latest',
  messages: [{ role: 'user', content }],
  ...extra,
});

describe('resolveRoute', () => {
  it('builds the US Mistral URL for the two allowed paths', () => {
    assert.equal(resolveRoute('mistral', 'POST', '/v1/ocr').url, 'https://api.us.mistral.ai/v1/ocr');
    assert.equal(
      resolveRoute('mistral', 'POST', '/v1/chat/completions').url,
      'https://api.us.mistral.ai/v1/chat/completions',
    );
  });

  const refused: Array<[string, unknown, unknown, unknown]> = [
    ['a destination not on the list', 'vertex', 'POST', '/v1/ocr'],
    ['a name from the object prototype', 'toString', 'POST', '/v1/ocr'],
    ['the files API', 'mistral', 'POST', '/v1/files'],
    ['a GET on a POST path', 'mistral', 'GET', '/v1/ocr'],
    ['a query string', 'mistral', 'POST', '/v1/ocr?x=1'],
    ['a climb out of the path', 'mistral', 'POST', '/v1/../v1/ocr'],
    ['an encoded climb', 'mistral', 'POST', '/v1/%2e%2e/v1/ocr'],
    ['a path with no leading slash', 'mistral', 'POST', 'v1/ocr'],
    ['a path that is no string', 'mistral', 'POST', ['/v1/ocr']],
  ];

  for (const [name, id, method, path] of refused) {
    it(`refuses ${name}`, () => {
      assert.throws(() => resolveRoute(id, method, path), SinGateRefusedError);
    });
  }
});

describe('the Mistral body check', () => {
  it('passes an OCR page sent inline and a chat with an inline image', () => {
    checkBody('/v1/ocr', ocrBody({ type: 'image_url', image_url: INLINE_PAGE }));
    checkBody('/v1/chat/completions', chatBody([{ type: 'image_url', image_url: { url: INLINE_PAGE } }]));
    checkBody('/v1/chat/completions', chatBody('plain text', { stream: false }));
  });

  const refused: Array<[string, string, unknown]> = [
    ['an OCR document by URL', '/v1/ocr', ocrBody({ type: 'document_url', document_url: 'https://x.test/a.pdf' })],
    ['an OCR image by URL', '/v1/ocr', ocrBody({ type: 'image_url', image_url: 'https://x.test/a.png' })],
    ['an OCR stored file', '/v1/ocr', ocrBody({ type: 'file', file_id: 'file-1' })],
    ['an OCR page as JPEG', '/v1/ocr', ocrBody({ type: 'image_url', image_url: 'data:image/jpeg;base64,AA' })],
    ['an OCR body with no document', '/v1/ocr', { model: MISTRAL_OCR.model }],
    ['a chat image by URL', '/v1/chat/completions', chatBody([{ type: 'image_url', image_url: { url: 'https://x.test/a.png' } }])],
    ['a chat image as a bare URL', '/v1/chat/completions', chatBody([{ type: 'image_url', image_url: 'https://x.test/a.png' }])],
    ['tools', '/v1/chat/completions', chatBody('hi', { tools: [] })],
    ['a nested file id', '/v1/chat/completions', chatBody([{ type: 'file', file_id: 'file-1' }])],
    ['a streamed answer', '/v1/chat/completions', chatBody('hi', { stream: true })],
    ['a model not on the list', '/v1/chat/completions', { ...chatBody('hi'), model: 'mistral-large-latest' }],
    ['the OCR model on the chat path', '/v1/chat/completions', { ...chatBody('hi'), model: MISTRAL_OCR.model }],
  ];

  for (const [name, path, body] of refused) {
    it(`refuses ${name}`, () => {
      assert.throws(() => checkBody(path, body), SinGateRefusedError);
    });
  }
});

// #643 item 4: the list stays in code, and the OCR model with its list price is one line.
describe('the models the gate lets out', () => {
  it('lets out the sent OCR model and the chat model on their own paths only', () => {
    assert.equal(mistralAllowsModel('/v1/ocr', MISTRAL_OCR.model), true);
    assert.equal(mistralAllowsModel('/v1/chat/completions', 'mistral-small-latest'), true);
    assert.equal(mistralAllowsModel('/v1/chat/completions', MISTRAL_OCR.model), false);
    assert.equal(mistralAllowsModel('/v1/ocr', 'mistral-small-latest'), false);
  });

  it('lets out no other model, no model that is not a string, and nothing on a path it does not know', () => {
    for (const model of ['mistral-medium-latest', 'mistral-small-2603', 'Mistral-Small-Latest', '', undefined, null, ['mistral-small-latest']]) {
      assert.equal(mistralAllowsModel('/v1/chat/completions', model), false, String(model));
    }
    for (const path of ['/v1/files', 'constructor', '__proto__', 'toString']) {
      assert.equal(mistralAllowsModel(path, 'mistral-small-latest'), false, path);
    }
  });

  it('reads the OCR model and its list price a page from one line: the caller, the gate and the price agree', () => {
    assert.equal(OCR_MODEL, MISTRAL_OCR.model);
    assert.equal(MISTRAL_LIST_PRICES_USD.ocrPerPage, MISTRAL_OCR.usdPerPage);
    // a pin's own rate can never take a page under the gate's floor
    assert.ok(MISTRAL_OCR.usdPerPage >= DESTINATIONS.mistral.floorUsd('/v1/ocr'));
  });
});
