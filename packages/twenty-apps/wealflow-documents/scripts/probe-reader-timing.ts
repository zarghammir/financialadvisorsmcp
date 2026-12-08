// How long the local page reader takes: one page after another, then three pages at once, then a
// range of three pages in one request. Test files only; it prints seconds and page counts, never text.
// Run from the app:
//   WEALFLOW_READER_SOCKET=$HOME/.wealflow-reader/reader.sock \
//   WEALFLOW_READER_SECRET=$(cat $HOME/.wealflow-reader/secret) node scripts/probe-reader-timing.ts <pdf>
import { readFileSync } from 'node:fs';

import { readPages } from '../src/sin-gate/gate.ts';

const [path] = process.argv.slice(2);
if (path === undefined) throw new Error('usage: probe-reader-timing.ts <pdf>');
const file = new Uint8Array(readFileSync(path));

const time = async (label: string, firstPage: number, lastPage: number): Promise<number> => {
  const began = Date.now();
  const answer = await readPages({ requestId: `probe-${label}-${firstPage}`.replace(/[^a-z0-9-]/gi, '-'), file, firstPage, lastPage });
  const seconds = (Date.now() - began) / 1000;
  console.log(JSON.stringify({ label, firstPage, lastPage, seconds, pages: answer.pages.length, pageCount: answer.pageCount }));
  return seconds;
};

console.log('-- one page after another');
for (const page of [1, 2, 3]) await time('serial', page, page);
console.log('-- three pages at once, a request each');
const began = Date.now();
await Promise.all([4, 5, 6].map((page) => time('parallel', page, page)));
console.log(JSON.stringify({ label: 'parallel-wall', seconds: (Date.now() - began) / 1000 }));
console.log('-- three pages in one request');
await time('range', 7, 9);
