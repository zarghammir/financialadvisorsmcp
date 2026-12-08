import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { formWord } from '../src/extract/form-words.ts';
import { GIFI_CODES, T1_CODES, T2_LINES, T2_WORDS } from '../src/extract/line-codes.ts';
import { pythonSplit } from '../src/extract/python-text.ts';

// #522 PR 2: the code lists against main's, in two ways. Each file byte for byte with main's, and
// each list as main's own Python loader reads it. Prints sizes and hashes only.
// Run from the app: node scripts/compare-codes-with-main.ts [main commit]

const MAIN = process.argv[2] ?? '9fe74ef82fcd6c4b16a30df77bfa92344bf205d5';
const MAIN_DIR = 'apps/api/wealflow/pipeline/extract';
const CODES = join(import.meta.dirname, '..', 'src', 'extract', 'codes');
const LISTS = ['t1_lines', 't2_lines', 'gifi', 't2_words'];

const fromMain = (path: string): Buffer => execFileSync('git', ['show', `${MAIN}:${MAIN_DIR}/${path}`], { maxBuffer: 1 << 26 });
const sha256 = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex');
const sorted = (values: Iterable<string>): string[] => [...values].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));

let same = true;
const row = (cells: (string | number)[]) => console.log(`| ${cells.join(' | ')} |`);

console.log(`main ${MAIN}\n`);
row(['file', 'main bytes', 'ours bytes', 'main sha256', 'byte for byte']);
row(['---', '---', '---', '---', '---']);
for (const name of LISTS) {
  const main = fromMain(`codes/${name}.csv`);
  const ours = Buffer.from((JSON.parse(readFileSync(join(CODES, `${name.replace('_', '-')}.json`), 'utf8')) as { csv: string }).csv, 'utf8');
  same &&= main.equals(ours);
  row([`${name}.csv`, main.length, ours.length, sha256(main).slice(0, 16), main.equals(ours) ? 'yes' : '**no**']);
}
const mainSources = fromMain('codes/SOURCES.md');
const ourSources = readFileSync(join(CODES, 'SOURCES.md'));
same &&= mainSources.equals(ourSources);
row(['SOURCES.md', mainSources.length, ourSources.length, sha256(mainSources).slice(0, 16), mainSources.equals(ourSources) ? 'yes' : '**no**']);

// every word of every T1 label: a wide sample of what a page prints, through both form-word readers
const t1Csv = fromMain('codes/t1_lines.csv').toString('utf8');
const samples = [...pythonSplit(t1Csv), 'Income,', '(see', "auditor's", 're-evaluate', 'Line:', '300', 'T2', '4a', '$', 'corporation’s', '', ' Total.', 'ÉTAT'];

const ours = {
  t1Codes: sha256(sorted(T1_CODES).join('\n')),
  t2Lines: sha256(sorted(T2_LINES).join('\n')),
  gifiCodes: sha256(sorted(GIFI_CODES).join('\n')),
  t2Words: sha256(sorted(T2_WORDS.keys()).map((schedule) => `${schedule}:${sorted(T2_WORDS.get(schedule) ?? []).join(' ')}`).join('\n')),
  formWords: sha256(samples.map((sample) => formWord(sample) ?? '<none>').join('\n')),
  counts: [T1_CODES.size, T2_LINES.size, GIFI_CODES.size, T2_WORDS.size, [...T2_WORDS.values()].reduce((total, words) => total + words.size, 0)].join(' '),
};

// main's loader, run as it is: its two modules and the lists, from git, in a scratch folder
const scratch = mkdtempSync(join(tmpdir(), 'codes-main-'));
try {
  mkdirSync(join(scratch, 'codes'));
  for (const name of LISTS) writeFileSync(join(scratch, 'codes', `${name}.csv`), fromMain(`codes/${name}.csv`));
  writeFileSync(join(scratch, 'line_codes.py'), fromMain('line_codes.py'));
  writeFileSync(join(scratch, 'form_words.py'), fromMain('form_words.py'));
  writeFileSync(join(scratch, 'samples.json'), JSON.stringify(samples));
  const program = `
import hashlib, json, sys
sys.path.insert(0, sys.argv[1])
import line_codes as c
from form_words import form_word
h = lambda text: hashlib.sha256(text.encode('utf-8')).hexdigest()
samples = json.load(open(sys.argv[1] + '/samples.json', encoding='utf-8'))
print(json.dumps({
  't1Codes': h('\\n'.join(sorted(c.T1_CODES))),
  't2Lines': h('\\n'.join(sorted(s + ' ' + l for s, l in c.T2_LINES))),
  'gifiCodes': h('\\n'.join(sorted(c.GIFI_CODES))),
  't2Words': h('\\n'.join(s + ':' + ' '.join(sorted(c.T2_WORDS[s])) for s in sorted(c.T2_WORDS))),
  'formWords': h('\\n'.join(form_word(t) or '<none>' for t in samples)),
  'counts': ' '.join(str(n) for n in [len(c.T1_CODES), len(c.T2_LINES), len(c.GIFI_CODES), len(c.T2_WORDS), sum(len(v) for v in c.T2_WORDS.values())]),
}))`;
  const python = JSON.parse(execFileSync('python3', ['-I', '-c', program, scratch], { encoding: 'utf8' })) as Record<string, string>;
  console.log(`\n${samples.length} sample words through both form-word readers\n`);
  row(['loaded list', 'main (Python)', 'ours (TypeScript)', 'same']);
  row(['---', '---', '---', '---']);
  for (const [key, value] of Object.entries(ours)) {
    same &&= python[key] === value;
    const show = (text: string) => (key === 'counts' ? text : text.slice(0, 16));
    row([key, show(python[key]), show(value), python[key] === value ? 'yes' : '**no**']);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

console.log(same ? '\nall the same' : '\nDIFFERENT');
process.exitCode = same ? 0 : 1;
