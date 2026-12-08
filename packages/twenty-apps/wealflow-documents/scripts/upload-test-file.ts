// Uploads one file the way the Upload page does and creates its document, then prints the document id.
// For timing and smoke runs on the local stack. Made-up or test files only.
// Run from the app after `set -a; . ./.env.local; set +a`:
//   node scripts/upload-test-file.ts <path-to-pdf> "<label>.pdf"
import { readFileSync } from 'node:fs';
import { CoreApiClient } from 'twenty-client-sdk/core';
import { MetadataApiClient } from 'twenty-client-sdk/metadata';

const [path, label] = process.argv.slice(2);
if (path === undefined || label === undefined) throw new Error('usage: upload-test-file.ts <pdf> <label>');

const ATTACHMENT_FIELD_ID = 'b511b002-7f3a-4c2d-8e1f-511000000102';

const metadata = new MetadataApiClient();
const uploaded = await metadata.uploadFile({
  fileBuffer: new Uint8Array(readFileSync(path)),
  filename: label,
  fieldMetadataUniversalIdentifier: ATTACHMENT_FIELD_ID,
});
const core = new CoreApiClient();
const created = await core.mutation({
  createExtractedDocument: {
    __args: { data: { name: label, attachment: [{ fileId: uploaded.id, label }] } },
    id: true,
  },
});
console.log(created.createExtractedDocument?.id);
