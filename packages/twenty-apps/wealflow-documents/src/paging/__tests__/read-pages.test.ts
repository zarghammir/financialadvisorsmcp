import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { readAllPages, type PageAnswer } from '../read-pages.ts';

// A fake store that, like Twenty, gives at most `cap` rows a page whatever the caller asks (#783).
const store = (rows: number[], cap: number, overrides: { dropCursor?: boolean } = {}) => {
  const asked: (string | undefined)[] = [];
  const readPage = async (after: string | undefined): Promise<PageAnswer<number>> => {
    asked.push(after);
    const start = after === undefined ? 0 : Number(after);
    const nodes = rows.slice(start, start + cap);
    const more = start + cap < rows.length;
    return { nodes, hasNextPage: more, endCursor: more && overrides.dropCursor !== true ? String(start + cap) : null };
  };
  return { readPage, asked };
};

describe('readAllPages: a list read page by page (#783)', () => {
  it('reads every page past the row cap and says the list is complete', async () => {
    const rows = Array.from({ length: 450 }, (_, index) => index);
    const { readPage, asked } = store(rows, 200);
    const answer = await readAllPages(readPage, 5);
    assert.deepEqual(answer?.nodes, rows);
    assert.equal(answer?.complete, true);
    assert.deepEqual(asked, [undefined, '200', '400']);
  });

  it('reads one short page in one call', async () => {
    const { readPage, asked } = store([1, 2, 3], 200);
    assert.deepEqual(await readAllPages(readPage, 5), { nodes: [1, 2, 3], complete: true });
    assert.equal(asked.length, 1);
  });

  it('NEGATIVE: stops at the page limit and says the list is incomplete', async () => {
    const rows = Array.from({ length: 1200 }, (_, index) => index);
    const { readPage, asked } = store(rows, 200);
    const answer = await readAllPages(readPage, 5);
    assert.equal(answer?.complete, false);
    assert.equal(answer?.nodes.length, 1000);
    assert.equal(asked.length, 5);
  });

  it('NEGATIVE: a page that says "more" with no cursor is incomplete, not complete', async () => {
    const rows = Array.from({ length: 450 }, (_, index) => index);
    const { readPage, asked } = store(rows, 200, { dropCursor: true });
    const answer = await readAllPages(readPage, 5);
    assert.equal(answer?.complete, false);
    assert.equal(answer?.nodes.length, 200);
    assert.equal(asked.length, 1);
  });

  it('NEGATIVE: an empty cursor string is no cursor', async () => {
    const answer = await readAllPages(async () => ({ nodes: [1], hasNextPage: true, endCursor: '' }), 5);
    assert.deepEqual(answer, { nodes: [1], complete: false });
  });

  it('an unreadable page makes the whole read unreadable, whatever came before', async () => {
    let calls = 0;
    const answer = await readAllPages(async () => {
      calls += 1;
      return calls === 1 ? { nodes: [1], hasNextPage: true, endCursor: 'c1' } : undefined;
    }, 5);
    assert.equal(answer, undefined);
  });
});
