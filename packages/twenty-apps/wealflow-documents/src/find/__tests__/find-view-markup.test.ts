import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const page = readFileSync(new URL('../../components/find-view.front-component.tsx', import.meta.url), 'utf8');

describe('the Find page is built from the kit (#1079)', () => {
  it('no raw control, no literal colour, no borderless action', () => {
    assert.doesNotMatch(page, /<(button|input|select|textarea|a)[\s>]/);
    assert.doesNotMatch(page, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
    assert.doesNotMatch(page, /variant="(ghost|link|soft)"/);
    assert.doesNotMatch(page, /tertiary/);
    for (const piece of ['Button', 'Input', 'InputGroup', 'KitTag', 'Avatar', 'Card.Root', 'KitCallout', 'Skeleton', 'Heading', 'Text']) assert.match(page, new RegExp(`<${piece}[\\s.>]`), piece);
    assert.doesNotMatch(page, /<Callout[\s>]|twenty-ui\/components\/feedback/);
  });

  it('no dead rows: a client row opens its person or company, a document row opens that document', () => {
    assert.match(page, /const openClient = \(row: ClientRow\) => void navigate\(AppPath\.RecordShowPage, \{ objectNameSingular: row\.kind, objectRecordId: row\.id \}\);/);
    assert.match(page, /const openDocument = \(row: DocumentRow\) => void navigate\(AppPath\.RecordShowPage, \{ objectNameSingular: 'extractedDocument', objectRecordId: row\.id \}\);/);
    assert.match(page, /<Button variant="outline" fullWidth style=\{style\(\)\.row\} onClick=\{\(\) => openClient\(row\)\}>/);
    assert.match(page, /<Button variant="outline" fullWidth style=\{style\(\)\.row\} onClick=\{\(\) => openDocument\(row\)\}>/);
    assert.equal(page.match(/<Button variant="outline" fullWidth style=\{style\(\)\.row\}/g)?.length, 2);
  });

  it('the to-check pill never shrinks on a phone and sits at the row’s right edge on a wide screen', () => {
    // assert.match(page, /<span style=\{style\(\)\.pill\}>\s*<KitTag color="orange">\{toCheckWords\(row\.toCheck\)\}<\/KitTag>\s*<\/span>/);
    // walkthrough 11-25: the pill says "N not approved yet"; Check answers keeps "N to check"
    const live = page.replace(/\{\/\*[^]*?\*\/\}/g, '');
    assert.match(live, /<span style=\{style\(\)\.pill\}>\s*<KitTag color="orange">\{notApprovedWords\(row\.toCheck\)\}<\/KitTag>\s*<\/span>/);
    assert.doesNotMatch(live, /toCheckWords\(row\.toCheck\)/);
    assert.match(page, /pill: \{ flex: '0 0 auto', whiteSpace: 'nowrap' \}/);
    assert.match(page, /rowInner: \{ display: 'flex', alignItems: 'center', gap: spacing\[3\], minWidth: 0, width: '100vw', maxWidth: '100%' \}/);
    assert.match(page, /rowWords: \{[^}]*flex: '1 1 auto'/);
  });

  it('only the counts read may fail alone; a failed client or document read fails the page with Try again', () => {
    assert.equal(page.match(/\.catch\(\(\) => null\)/g)?.length, 1);
    assert.match(page, /readPending\(query, documentIds\)\.catch\(\(\) => null\)/);
    assert.match(page, /counts: pending === null \? 'failed' : pending\.complete \? 'all' : 'capped',/);
    assert.equal(page.match(/onClick=\{retry\}>Try again</g)?.length, 2);
  });

  // #1086 B1: capped counts read low; they never make the page say clients or documents are missing.
  it('capped counts say the Clients page’s capped words, and never the “missing” line', () => {
    assert.match(page, /everything: people\.complete && companies\.complete && documents\.complete && categories\.complete,/);
    assert.match(page, /\{loaded\.counts === 'capped' && <Text color="secondary">\{cappedCountsWords\(false\)\}<\/Text>\}/);
    const missing = page.split('\n').filter((line) => line.includes('some may be missing'));
    assert.equal(missing.length, 1);
    assert.match(missing[0], /^\s*\{!loaded\.everything && <Text/);
  });

  it('reads the waiting values only through the listed documents’ ids, and never asks for a SIN', () => {
    assert.doesNotMatch(page, /extractedFacts|status: \{ eq: 'PENDING' \}/);
    assert.match(page, /const documentIds = documents\.nodes\.map\(\(node\) => node\.id\);/);
    assert.doesNotMatch(page, /\bsin\b|sinFingerprint/i);
  });

  it('the model is safe for the browser bundle', () => {
    const source = readFileSync(new URL('../find-model.ts', import.meta.url), 'utf8');
    assert.deepEqual(source.split('\n').filter((line) => line.startsWith('import')), [
      "import { DOCUMENT_CATEGORIES, documentCategoryFor } from '../categories/document-category.ts';",
      "import { clientFileId } from '../client-files/client-file-id.ts';",
      "import { isValueToCheck, personName } from '../clients/clients-model.ts';",
      "import { holdsSin } from '../sin-gate/holds-sin.ts';",
    ]);
    const reads = readFileSync(new URL('../find-reads.ts', import.meta.url), 'utf8');
    assert.deepEqual(reads.split('\n').filter((line) => line.startsWith('import')), [
      "import { clientFileId } from '../client-files/client-file-id.ts';",
      "import { NOT_A_BLANK_LINE } from '../clients/clients-model.ts';",
      "import { PAGE_INFO, PAGE_SIZE, type Page, paging, type Read, readAll } from '../clients/read-all.ts';",
      // #1257: the rows Check answers shows open; open-rows.ts has no server imports (the pane bundles it too)
      "import { readOpenRowCounts } from '../review/open-rows.ts';",
    ]);
    // the filing step and the page must make the same copy id, so both use this one file
    const copyId = readFileSync(new URL('../../client-files/client-file-id.ts', import.meta.url), 'utf8');
    assert.deepEqual(copyId.split('\n').filter((line) => line.startsWith('import')), ["import { v5 } from 'uuid';"]);
  });

  it('reads each listed document’s copy by its id, and the category records for their names', () => {
    assert.match(page, /readCopies\(query, documentIds\)/);
    assert.match(page, /documentCategories: \{ __args: paging\(after\), pageInfo, edges: \{ node: \{ id: true, name: true \} \} \}/);
  });

  it('the title is the noun "Find", with no question under it', () => {
    assert.match(page, /<Heading level=\{1\} size="lg">\s*Find\s*<\/Heading>/);
    assert.doesNotMatch(page, /\?<\/Text>|Where is this/);
    assert.match(page, /placeholder="Search clients and documents"/);
  });
});
