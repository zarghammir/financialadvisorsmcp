// Rebuild after changing codes/t1-lines.json. The source remains the reference copy.
import { readFileSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
const root = new URL('../src/extract/', import.meta.url);
const source = JSON.parse(readFileSync(new URL('codes/t1-lines.json', root), 'utf8'));
writeFileSync(new URL('codes/t1-lines-compressed.json', root), JSON.stringify({ deflateBase64: deflateSync(source.csv, { level: 9 }).toString('base64') }) + '\n');
