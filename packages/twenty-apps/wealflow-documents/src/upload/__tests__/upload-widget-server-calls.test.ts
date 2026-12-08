import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

// The table restyle must not touch how files go up or what the widget asks the server.
// Each hash is of that function’s text as main 652834978 has it; a deliberate change updates it here.
const PINNED_BLOCKS: Record<string, string> = {
  // readToCheckCounts: '99402662a621cdf1',
  // changed on purpose (#1230): it also asks each value's reason, so a blank that asks a check is counted
  // readToCheckCounts: 'aa31bb8f8085e053',
  // changed on purpose (#1257): a document with values waiting is counted by the rows Check answers shows
  // readToCheckCounts: '445fe512cfd4f6af',
  // changed on purpose (#1259 review): rows read again only where the waiting count moved; the server's count where they can't be read
  readToCheckCounts: '566f1ca8d2896d55',
  fetchAttachmentFieldMetadataId: '836f40c2c4ef0ab0',
  getAttachmentFieldMetadataId: '6c1781072398ec54',
  readBatchIds: 'a86103e4aef749ad',
  saveBatchIds: 'ade271f04dc5af4a',
  fetchExistingDocuments: '5233e6c1ec64bd24',
  handleFileSelect: 'c29d90ec84e4df9c',
  addFiles: 'f8b635098da12f92',
  markFailed: 'f75edec2ebc90d6b',
  uploadAndCreateRecord: '64ccea95161b44b6',
  handleRetry: '780330b24b17df60',
  handleReadAgain: '8ad512957e5580d3',
  openDocumentsToSort: 'b45c296dfc4a7ac8',
  openLibrary: '900258691af84776',
  // changed on purpose: the check screen is told it came from the Upload page or its dashboard
  reviewDocuments: '876ecc50db14230c',
  runAction: '64940d6f23ff95cc',
};

const lines = readFileSync(new URL('../../components/upload-widget.front-component.tsx', import.meta.url), 'utf8').split('\n');

// From `const name =` to the closing line at the same indent, or to the line before the next statement.
const blockOf = (name: string): string => {
  const start = lines.findIndex((line) => new RegExp(`^\\s*(export )?const ${name} = `).test(line));
  assert.notEqual(start, -1, name);
  const indent = lines[start].match(/^\s*/)?.[0] ?? '';
  let end = start + 1;
  while (end < lines.length && !(lines[end].startsWith(indent) && /^\S/.test(lines[end].slice(indent.length)))) end++;
  const closing = /^[})\]]/.test(lines[end]?.slice(indent.length) ?? '');
  return lines.slice(start, closing ? end + 1 : end).join('\n').trimEnd();
};

describe('the upload widget keeps its uploads and server calls as main has them', () => {
  for (const [name, hash] of Object.entries(PINNED_BLOCKS)) {
    it(name, () => {
      assert.equal(createHash('sha256').update(blockOf(name)).digest('hex').slice(0, 16), hash);
    });
  }
});
