import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { holdsSin } from '../../sin-gate/holds-sin.ts';
import { SIN_FILE_NAME_STAND_IN, sinInDigitWindows, sinInStem, storedFileName } from '../stored-file-name.ts';

// The 31 made-up names of CR-1's probe on #1067, rebuilt from its review, all from 046 454 286, the
// example number the SIN gate's own tests use. `caughtBy`: which check finds it; the shared rule alone missed the last five SIN rows.
const SIN_NAMES: [name: string, caughtBy: 'shared rule' | 'name without extension' | 'nine-digit window'][] = [
  ['046454286.pdf', 'shared rule'],
  ['046-454-286.pdf', 'shared rule'],
  ['046 454 286.pdf', 'shared rule'],
  ['046_454_286.pdf', 'shared rule'],
  ['046.454.286.pdf', 'shared rule'],
  ['046/454/286.pdf', 'shared rule'],
  ['046–454–286.pdf', 'shared rule'],
  ['(046 454 286).pdf', 'shared rule'],
  ['SIN 046 454 286.pdf', 'shared rule'],
  ['SIN046454286.pdf', 'shared rule'],
  ['046454286Chen.pdf', 'shared rule'],
  ['2024-04-30 046454286.pdf', 'shared rule'],
  ['INV 88231 046-454-286.pdf', 'shared rule'],
  ['046454286.PDF', 'shared rule'],
  ['0 4 6 4 5 4 2 8 6 .pdf', 'shared rule'],
  ['0 4 6 4 5 4 2 8 6 notice.pdf', 'shared rule'],
  ['T1_046454286.pdf', 'shared rule'],
  ['Sara Chen 046 454 286 T1 2024.pdf', 'shared rule'],
  ['T1 046-454-286.pdf', 'shared rule'],
  ['046454286_T1_2024.pdf', 'shared rule'],
  ['0 4 6 4 5 4 2 8 6.pdf', 'name without extension'],
  ['Chen 0 4 6 4 5 4 2 8 6.pdf', 'name without extension'],
  ['T1046454286.pdf', 'nine-digit window'],
  ['2024046454286.pdf', 'nine-digit window'],
  ['0464542861.pdf', 'nine-digit window'],
];
const CLEAN_NAMES = ['Scan_20241105_143022.pdf', 'T1 2024 Chen.pdf', 'IMG_4471.JPG', 'NOA 2023.pdf', 'Statements 2024-12-31.pdf'];
// A false "Document" only costs a name (PM, 20 Nov): a date and an invoice number make a window that passes.
const ACCEPTED_FALSE_POSITIVE = 'Invoice 2024-03-15 #4471.pdf';

describe('an uploaded file name is stored without a SIN (#1064)', () => {
  it('has all 31 of CR-1’s names: 25 with a SIN, 6 without', () => {
    assert.equal(SIN_NAMES.length + CLEAN_NAMES.length + 1, 31);
    assert.equal(SIN_NAMES.length, 25);
  });

  for (const [name, caughtBy] of SIN_NAMES) {
    it(`screens ${JSON.stringify(name)} (${caughtBy})`, () => {
      assert.equal(storedFileName(name), `${SIN_FILE_NAME_STAND_IN}${name.slice(name.lastIndexOf('.'))}`);
    });
  }

  for (const name of CLEAN_NAMES) {
    it(`keeps ${JSON.stringify(name)} as uploaded`, () => assert.equal(storedFileName(name), name));
  }

  it('screens a dated invoice number, an accepted false positive', () => {
    assert.equal(storedFileName(ACCEPTED_FALSE_POSITIVE), 'Document.pdf');
  });

  it('keeps only a plain 2 to 5 letter extension', () => {
    assert.equal(storedFileName('046454286.pdf'), 'Document.pdf');
    assert.equal(storedFileName('046454286.p7m'), 'Document');
    assert.equal(storedFileName('046454286.backup'), 'Document');
    assert.equal(storedFileName('046454286'), 'Document');
    assert.equal(storedFileName(''), '');
  });

  // Controls: each new check finds names the shared rule misses, and neither check is redundant.
  it('control: the name without its extension catches what the shared rule misses', () => {
    for (const [name] of SIN_NAMES.filter(([, caughtBy]) => caughtBy === 'name without extension')) {
      assert.equal(holdsSin(name), false, name);
      assert.equal(sinInStem(name), true, name);
    }
  });

  it('control: the nine-digit windows catch what both other checks miss', () => {
    for (const [name] of SIN_NAMES.filter(([, caughtBy]) => caughtBy === 'nine-digit window')) {
      assert.equal(holdsSin(name), false, name);
      assert.equal(sinInStem(name), false, name);
      assert.equal(sinInDigitWindows(name), true, name);
    }
  });

  it('control: no check fires on a clean name', () => {
    for (const name of CLEAN_NAMES) {
      assert.deepEqual([holdsSin(name), sinInStem(name), sinInDigitWindows(name)], [false, false, false], name);
    }
  });
});

// The widget can't render under node --test (no JSX), so these read its source.
const code = readFileSync(new URL('../../components/upload-widget.front-component.tsx', import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, '');

describe('the upload widget stores the screened name everywhere (#1064)', () => {
  it('names each new row with the screened name, and reads the file’s own name nowhere else', () => {
    assert.match(code, /name: storedFileName\(file\.name\),/);
    assert.equal(code.match(/\bfile\.name\b/g)?.length, 1);
  });

  it('that row name is the stored file’s name, the document’s name and the attachment label', () => {
    assert.match(code, /uploadFile\(row\.file, \{\s*fieldMetadataId,\s*fileName: row\.name,\s*\}\)/);
    assert.match(code, /createExtractedDocument: \{\s*__args: \{\s*data: \{\s*name: row\.name,\s*attachment: \[\s*\{\s*fileId: uploadResult\.file\.fileId,\s*label: row\.name,/);
  });

  it('control: the checks above fail on the widget as it was', () => {
    const before = code.replace('name: storedFileName(file.name),', 'name: file.name,');
    assert.doesNotMatch(before, /name: storedFileName\(file\.name\),/);
    assert.match(before, /name: file\.name,/);
    assert.notEqual(storedFileName('T1046454286.pdf'), 'T1046454286.pdf');
  });
});
