import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { documentWords, parsePageWordsFile, withoutHidden } from '../../extract/document-words.ts';
import { extractDocument, type FactRow } from '../../extract/extract-document.ts';
import { familySchema } from '../../extract/schema-pack.ts';
import { SYNTHETIC_NOA_ANSWER, SYNTHETIC_NOA_PAGES } from '../../extract/__tests__/synthetic-noa.ts';
import { pageWordsBytes, SYNTHETIC_T1_ANSWER, SYNTHETIC_T1_PAGES } from '../../extract/__tests__/synthetic-t1.ts';
import { type PageWordsFile } from '../../pipeline/read-document.ts';
import { answerKey, type ProducedFact, reproduced, sameValue, scoreDocument, type StoredFact } from '../answer-key.ts';
import { readWithAnswer, type ReplayFact, replayDocument, type TreeReader } from '../replay.ts';
import { BLIND_SPOTS, gateVerdict, scoreReport, type ScoredDocument } from '../report.ts';
import { checkAgainstCommit, pinnedLine, treeSha } from '../tree-sha.ts';

// #845: a made-up notice and return read once, as the reader would, stand for the stored reading
// the owner reviewed; the replay must give that reading back before it can score a change.

const READER: TreeReader = { extractDocument, documentWords, parsePageWordsFile, withoutHidden, familySchema };
const filesOf = (pages: readonly PageWordsFile[]) =>
  pages.map((page) => ({ label: `page-${String(page.pageNumber).padStart(4, '0')}-words.json`, bytes: pageWordsBytes(page) }));
const NOA_SINGLES = new Set(familySchema('NOA')?.singleFields.map((field) => field.fieldName));

const storedOf = (facts: readonly FactRow[], status = 'APPROVED'): ReplayFact[] =>
  facts.map((fact) => ({ ...fact, status, editedValue: null, partyIndex: fact.partyIndex ?? null }));

// the stored reading: the synthetic answer read through the real path once
const firstRead = async (family: string, pages: readonly PageWordsFile[], answer: unknown) => {
  const read = await readWithAnswer(READER, { documentFamily: family, files: filesOf(pages), stored: [] }, () => ({ answer, notRebuilt: 0 }));
  assert.equal(read.outcome, 'ready');
  return read.facts;
};
const replayOf = async (family: string, pages: readonly PageWordsFile[], stored: readonly ReplayFact[], reader = READER) =>
  replayDocument(reader, { documentFamily: family, files: filesOf(pages), stored });

// a head that reads like this tree, then changes what it stores
const changedHead = (change: (rows: FactRow[]) => FactRow[]): TreeReader => ({
  ...READER,
  extractDocument: (documentId, runId, dependencies) =>
    extractDocument(documentId, runId, { ...dependencies, createFacts: (rows) => dependencies.createFacts(change(rows)) }),
});
const TOTAL_INCOME = 'noa.line_15000_total_income';

describe('the replay gives the stored reading back (its floor)', () => {
  it('rebuilds a notice’s answer from the stored boxes: every stored value comes back', async () => {
    const stored = storedOf(await firstRead('NOA', SYNTHETIC_NOA_PAGES, SYNTHETIC_NOA_ANSWER));
    const again = await replayOf('NOA', SYNTHETIC_NOA_PAGES, stored);
    assert.equal(again.outcome, 'ready');
    assert.equal(again.notRebuilt, 0);
    const floor = reproduced(stored, again.facts);
    assert.ok(floor.storedValues > 10);
    assert.equal(floor.reproduced, floor.storedValues);
    // and the holds too: the rebuilt answer is read as the first one was
    assert.deepEqual(
      again.facts.map((fact) => [fact.fieldName, fact.holdReason]),
      stored.map((fact) => [fact.fieldName, fact.holdReason]),
    );
  });

  it('rebuilds a return’s answer the same way', async () => {
    const stored = storedOf(await firstRead('T1', SYNTHETIC_T1_PAGES, SYNTHETIC_T1_ANSWER));
    const again = await replayOf('T1', SYNTHETIC_T1_PAGES, stored);
    const floor = reproduced(stored, again.facts);
    assert.ok(floor.storedValues > 3);
    assert.equal(floor.reproduced, floor.storedValues);
  });

  it('NEGATIVE: a stored box with no words in it is counted as not rebuilt, never guessed', async () => {
    const stored = storedOf(await firstRead('NOA', SYNTHETIC_NOA_PAGES, SYNTHETIC_NOA_ANSWER)).map((fact) =>
      fact.fieldName === 'noa.taxpayer_name' ? { ...fact, boxX: 0.99, boxY: 0.99, boxWidth: 0.001, boxHeight: 0.001 } : fact,
    );
    const again = await replayOf('NOA', SYNTHETIC_NOA_PAGES, stored);
    assert.equal(again.notRebuilt, 1);
    assert.equal(reproduced(stored, again.facts).reproduced, reproduced(stored, again.facts).storedValues - 1);
  });
});

describe('scoring a change against the key', () => {
  const scored = async (head: TreeReader, status = 'APPROVED', edit: (stored: ReplayFact[]) => ReplayFact[] = (stored) => stored) => {
    const stored = edit(storedOf(await firstRead('NOA', SYNTHETIC_NOA_PAGES, SYNTHETIC_NOA_ANSWER), status));
    const [base, now] = [await replayOf('NOA', SYNTHETIC_NOA_PAGES, stored), await replayOf('NOA', SYNTHETIC_NOA_PAGES, stored, head)];
    return { stored, score: scoreDocument(stored, base.facts, now.facts, NOA_SINGLES), now };
  };

  it('scores the same code as matched, every key value, nothing lost', async () => {
    const { stored, score } = await scored(READER);
    assert.equal(score.keyFacts, answerKey(stored).length);
    assert.deepEqual([score.matched, score.lost, score.changed, score.added, score.gone], [score.keyFacts, 0, 0, 0, 0]);
  });

  it('CONTROL: a head that no longer reads an approved line loses it, by its code', async () => {
    const { score } = await scored(changedHead((rows) => rows.filter((row) => row.fieldName !== TOTAL_INCOME)));
    assert.deepEqual([score.lost, score.lostToNothing, score.lostKinds], [1, 1, ['line 15000']]);
  });

  it('CONTROL: a head that reads an approved value wrong loses it to a wrong value', async () => {
    const { score } = await scored(changedHead((rows) => rows.map((row) => (row.fieldName === 'noa.tax_year' ? { ...row, extractedValue: '2023' } : row))));
    assert.deepEqual([score.lost, score.lostToWrong, score.lostKinds], [1, 1, ['noa.tax_year']]);
  });

  it('CONTROL: a head that throws loses every key value, never scores as nothing changed', async () => {
    const thrower: TreeReader = { ...READER, extractDocument: () => Promise.reject(new Error('broken')) };
    const { score, now } = await scored(thrower);
    assert.equal(now.outcome, 'thrown');
    assert.equal(score.lost, score.keyFacts);
  });

  it('counts a hold the head adds on an approved value as newly held, not lost', async () => {
    const { score } = await scored(changedHead((rows) => rows.map((row) => (row.fieldName === TOTAL_INCOME ? { ...row, holdReason: 'Check it.' } : row))));
    assert.deepEqual([score.lost, score.newlyHeld, score.matched], [0, 1, score.keyFacts]);
  });

  it('takes the value the owner typed as the key: a head that reads it gains it', async () => {
    const edit = (stored: ReplayFact[]) => stored.map((fact) => (fact.fieldName === TOTAL_INCOME ? { ...fact, status: 'EDITED', editedValue: '62,500' } : fact));
    const same = await scored(READER, 'APPROVED', edit);
    assert.deepEqual([same.score.edited, same.score.stillUnmatched, same.score.lost], [1, 1, 0]);
    const fixed = await scored(changedHead((rows) => rows.map((row) => (row.fieldName === TOTAL_INCOME ? { ...row, extractedValue: '62500.00' } : row))), 'APPROVED', edit);
    assert.deepEqual([fixed.score.gained, fixed.score.lost], [1, 0]);
  });

  it('counts a value the head reads that answers no key fact as new, and a dropped one as gone', async () => {
    const extra = await scored(changedHead((rows) => [...rows, { ...rows[0], fieldName: 'noa.line_99999', extractedValue: '1.00' }]));
    assert.deepEqual([extra.score.added, extra.score.gone, extra.score.lost], [1, 0, 0]);
  });

  it('NEGATIVE: a key that is all pending scores nothing: only approvals and edits are the key', async () => {
    const { score } = await scored(changedHead(() => []), 'PENDING');
    assert.deepEqual([score.keyFacts, score.lost], [0, 0]);
  });

  it('counts a rejected value the head reads again with no hold', async () => {
    const reject = (stored: ReplayFact[]) => stored.map((fact) => (fact.fieldName === TOTAL_INCOME ? { ...fact, status: 'REJECTED' } : fact));
    const { score } = await scored(READER, 'APPROVED', reject);
    assert.deepEqual([score.rejectedReadAtBase, score.rejectedReadAtHead], [1, 1]);
  });
});

describe('a value read matches the key however it is written', () => {
  it('matches a typed amount to the reader’s, and text with its spaces evened', () => {
    assert.equal(sameValue('62,000', '62000.00'), true);
    assert.equal(sameValue(' Jane  Doe ', 'Jane Doe'), true);
  });

  it('NEGATIVE: another amount, or text in another case, is another value', () => {
    assert.equal(sameValue('62,000', '62000.01'), false);
    assert.equal(sameValue('JANE', 'Jane'), false);
  });

  it('NEGATIVE: one read value answers one key fact, not two approvals of it', () => {
    const stored: StoredFact[] = [1, 2].map(() => ({ fieldName: TOTAL_INCOME, status: 'APPROVED', extractedValue: '5.00', editedValue: null }));
    const once: ProducedFact[] = [{ fieldName: TOTAL_INCOME, extractedValue: '5.00', holdReason: null }];
    const score = scoreDocument(stored, [...once, ...once], once);
    assert.deepEqual([score.matched, score.lost], [1, 1]);
  });
});

describe('the report and the merge gate', () => {
  const document = async (): Promise<ScoredDocument> => {
    const stored = storedOf(await firstRead('NOA', SYNTHETIC_NOA_PAGES, SYNTHETIC_NOA_ANSWER));
    const base = await replayOf('NOA', SYNTHETIC_NOA_PAGES, stored);
    const head = await replayOf('NOA', SYNTHETIC_NOA_PAGES, stored, changedHead((rows) => rows.filter((row) => row.fieldName !== TOTAL_INCOME)));
    const floor = reproduced(stored, base.facts);
    return {
      family: 'NOA',
      baseOutcome: base.outcome,
      headOutcome: head.outcome,
      storedValues: floor.storedValues,
      reproducedAtBase: floor.reproduced,
      notRebuiltAtBase: base.notRebuilt,
      score: scoreDocument(stored, base.facts, head.facts, NOA_SINGLES),
    };
  };
  const HEAD = 'abcdefabcdef1a2b3c4d5e6f7a8b9c0dabcdefab';

  it('prints counts and kinds only: no value of the document, one number a line', async () => {
    const scored = await document();
    const report = scoreReport('fedcbafedcba', HEAD.slice(0, 12), [scored]);
    const stored = storedOf(await firstRead('NOA', SYNTHETIC_NOA_PAGES, SYNTHETIC_NOA_ANSWER));
    for (const fact of stored.filter((one) => (one.extractedValue ?? '').length > 4)) assert.equal(report.includes(fact.extractedValue ?? ''), false, fact.fieldName);
    for (const line of report.split('\n').filter((one) => !one.startsWith('base ') && !one.startsWith('head '))) {
      assert.ok((line.match(/[0-9]+/g) ?? []).length <= 1, line);
    }
    assert.match(report, /^lost: 1$/m);
    assert.match(report, /^ {2}lost: line 15000$/m);
  });

  const BASE = 'fedcbafedcba9a8b7c6d5e4f3a2b1c0dfedcbafe';
  const FILES = ['packages/twenty-apps/wealflow-documents/src/extract/check-facts.ts'];
  const gate = (score: string | undefined, changedFiles: readonly string[] = FILES) => gateVerdict({ changedFiles, head: HEAD, mergeBase: BASE, score });
  const scoreOf = async (change: (one: ScoredDocument) => ScoredDocument = (one) => one) => scoreReport(BASE.slice(0, 12), HEAD.slice(0, 12), [change(await document())]);

  it('blocks a reading change whose score lost a key value, and passes one that lost none', async () => {
    const lost = await scoreOf();
    assert.equal(gate(lost).verdict, 'block');
    assert.deepEqual(gate(lost.replace(/^lost: 1$/m, 'lost: 0')), { verdict: 'pass', reason: 'lost 0' });
  });

  it('blocks a reading change with no score, or a score for another head', () => {
    assert.equal(gate(undefined).verdict, 'block');
    assert.equal(gate(`base ${BASE.slice(0, 12)}\nhead fedcba9a8b7c\nlost: 0\ndocuments with a key: 1\n`).verdict, 'block');
    assert.equal(gate(`base ${BASE.slice(0, 12)}\nhead abcdef\nlost: 0\n`).verdict, 'block');
  });

  // CR-1's B2 on #846: "lost" is measured against the base, so a base that read nothing passes nothing
  it('blocks a score whose base is not the PR’s merge base, the head’s own sha included', async () => {
    const clean = (await scoreOf()).replace(/^lost: 1$/m, 'lost: 0');
    assert.equal(gate(clean.replace(/^base .*$/m, 'base 0a1b2c3d4e5f')).verdict, 'block');
    assert.equal(gate(clean.replace(/^base .*$/m, `base ${HEAD.slice(0, 12)}`)).verdict, 'block');
    assert.equal(gate(clean.replace(/^base .*$/m, '')).verdict, 'block');
    assert.equal(gate(clean.replace(/^base .*$/m, `base ${BASE.slice(0, 4)}`)).verdict, 'block');
  });

  it('blocks a score whose base threw, gave a document nothing back, or has no documents count', async () => {
    const threw = await scoreOf((one) => ({ ...one, baseOutcome: 'thrown', reproducedAtBase: 0, score: { ...one.score, lost: 0 } }));
    assert.deepEqual(gate(threw).reason, 'a document was not read at base, so nothing of it could count as lost');
    const empty = await scoreOf((one) => ({ ...one, reproducedAtBase: 0, score: { ...one.score, lost: 0 } }));
    assert.deepEqual(gate(empty).reason, 'the base replay gave a document nothing back, so nothing of it could count as lost');
    const clean = (await scoreOf()).replace(/^lost: 1$/m, 'lost: 0');
    assert.equal(gate(clean.replace(/^documents with a key: .*$/m, '')).verdict, 'block');
  });

  // CR-1's B3 on #846: an empty key is its own verdict, never a pass
  it('calls an empty key no key, never a pass', () => {
    const empty = scoreReport(BASE.slice(0, 12), HEAD.slice(0, 12), []);
    assert.deepEqual(gate(empty), { verdict: 'noKey', reason: 'no key: nothing approved yet, so nothing was scored' });
  });

  // CR-1's B4 on #846: what the score can't see goes with every score
  it('prints what the score can not see with every score, and the T1 lines mode', async () => {
    const report = await scoreOf();
    for (const line of BLIND_SPOTS) assert.ok(report.includes(line), line);
    // CR-1's N-two on #846: the PR body's line on held values, missing from the printed list
    assert.ok(BLIND_SPOTS.some((line) => line.includes('held still counts as matched')));
    assert.match(report, /^T1 lines mode: the code default$/m);
    assert.match(scoreReport(BASE.slice(0, 12), HEAD.slice(0, 12), [], 'rules'), /^T1 lines mode: rules$/m);
  });

  it('NEGATIVE: needs no score for a change outside the reading', () => {
    assert.equal(gate(undefined, ['packages/twenty-apps/wealflow-documents/src/review/facts-pane-model.ts', 'packages/twenty-apps/wealflow-documents/src/answer-key/report.ts']).verdict, 'notNeeded');
  });
});

// CR-1's N-one on #846: a tree copied out of git can't be asked for its changes, so it pins its files
describe('a scored tree that is not a git checkout', () => {
  const SHA = 'abcdefabcdef1a2b3c4d5e6f7a8b9c0dabcdefab';
  const SOURCE = join('packages', 'twenty-apps', 'wealflow-documents', 'src', 'extract');
  const withTree = (check: (tree: string) => void): void => {
    const tree = mkdtempSync(join(tmpdir(), 'answer-key-tree-'));
    try {
      mkdirSync(join(tree, SOURCE), { recursive: true });
      writeFileSync(join(tree, SOURCE, 'check-facts.ts'), 'export const rule = 1;\n');
      check(tree);
    } finally {
      rmSync(tree, { recursive: true, force: true });
    }
  };

  it('prints the pinned sha while the files are the ones pinned', () => {
    withTree((tree) => {
      writeFileSync(join(tree, 'PINNED-SHA'), pinnedLine(tree, SHA));
      assert.equal(treeSha(tree), SHA.slice(0, 12));
    });
  });

  it('NEGATIVE: prints it dirty when a file changed after pinning, and the gate blocks it', () => {
    withTree((tree) => {
      writeFileSync(join(tree, 'PINNED-SHA'), pinnedLine(tree, SHA));
      writeFileSync(join(tree, SOURCE, 'check-facts.ts'), 'export const rule = 2;\n');
      assert.equal(treeSha(tree), `${SHA.slice(0, 12)}-dirty`);
      const score = scoreReport(`${SHA.slice(0, 12)}-dirty`, SHA.slice(0, 12), []).replace(/^base .*$/m, `base ${SHA.slice(0, 12)}`).replace(/^head .*$/m, `head ${treeSha(tree)}`);
      const verdict = gateVerdict({ changedFiles: [`${SOURCE}/check-facts.ts`], head: SHA, mergeBase: SHA, score });
      assert.equal(verdict.verdict, 'block');
    });
  });

  it('NEGATIVE: prints it dirty when a file was added after pinning', () => {
    withTree((tree) => {
      writeFileSync(join(tree, 'PINNED-SHA'), pinnedLine(tree, SHA));
      writeFileSync(join(tree, SOURCE, 'noa-rules.ts'), 'export const more = 1;\n');
      assert.equal(treeSha(tree), `${SHA.slice(0, 12)}-dirty`);
    });
  });

  it('NEGATIVE: prints it dirty when a file was renamed after pinning, its bytes the same', () => {
    withTree((tree) => {
      writeFileSync(join(tree, 'PINNED-SHA'), pinnedLine(tree, SHA));
      renameSync(join(tree, SOURCE, 'check-facts.ts'), join(tree, SOURCE, 'noa-rules.ts'));
      assert.equal(treeSha(tree), `${SHA.slice(0, 12)}-dirty`);
    });
  });

  it('NEGATIVE: never trusts a PINNED-SHA that gives a sha alone', () => {
    withTree((tree) => {
      writeFileSync(join(tree, 'PINNED-SHA'), `${SHA}\n`);
      assert.equal(treeSha(tree), `${SHA.slice(0, 12)}-dirty`);
    });
  });

  it('prints unknown with no PINNED-SHA', () => {
    withTree((tree) => assert.equal(treeSha(tree), 'unknown'));
  });
});

// #858 (CR-1's N1 and N2 on #857): a pin is tied to the commit, and the settings beside the source count
describe('pinning a copy against the commit it was made from', () => {
  const APP = join('packages', 'twenty-apps', 'wealflow-documents');
  const script = join(import.meta.dirname, '..', '..', '..', 'scripts', 'pin-tree.ts');
  const git = (repo: string, ...args: string[]) =>
    spawnSync('git', ['-C', repo, '-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
  const withCopy = (check: (copy: string, repo: string, sha: string) => void): void => {
    const [repo, copy] = [mkdtempSync(join(tmpdir(), 'answer-key-repo-')), mkdtempSync(join(tmpdir(), 'answer-key-copy-'))];
    try {
      mkdirSync(join(repo, APP, 'src', 'extract'), { recursive: true });
      writeFileSync(join(repo, APP, 'src', 'extract', 'check-facts.ts'), 'export const rule = 1;\n');
      writeFileSync(join(repo, APP, 'package.json'), '{ "name": "app" }\n');
      writeFileSync(join(repo, APP, 'tsconfig.json'), '{ "compilerOptions": {} }\n');
      git(repo, 'init', '-q');
      git(repo, 'add', '-A');
      git(repo, 'commit', '-q', '-m', 'the scored code');
      const sha = git(repo, 'rev-parse', 'HEAD').stdout.trim();
      cpSync(join(repo, APP), join(copy, APP), { recursive: true });
      check(copy, repo, sha);
    } finally {
      for (const folder of [repo, copy]) rmSync(folder, { recursive: true, force: true });
    }
  };
  const pin = (copy: string, repo: string, sha: string) => spawnSync(process.execPath, ['--no-warnings', script, copy, repo, sha], { encoding: 'utf8' });

  it('pins an exact copy, which then scores clean', () => {
    withCopy((copy, repo, sha) => {
      assert.deepEqual(checkAgainstCommit(copy, repo, sha), { ok: true });
      assert.equal(pin(copy, repo, sha).status, 0);
      assert.equal(treeSha(copy), sha.slice(0, 12));
    });
  });

  it('NEGATIVE: refuses a copy with a file edited before pinning, and writes nothing', () => {
    withCopy((copy, repo, sha) => {
      writeFileSync(join(copy, APP, 'src', 'extract', 'check-facts.ts'), 'export const rule = 2;\n');
      const result = pin(copy, repo, sha);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /^not pinned: the copy is not that sha/);
      assert.equal(existsSync(join(copy, 'PINNED-SHA')), false);
      assert.equal(treeSha(copy), 'unknown');
    });
  });

  it('NEGATIVE: refuses a copy with a file added or one missing, and a sha the repo has not', () => {
    withCopy((copy, repo, sha) => {
      writeFileSync(join(copy, APP, 'src', 'extract', 'noa-rules.ts'), 'export const more = 1;\n');
      assert.equal(checkAgainstCommit(copy, repo, sha).ok, false);
      rmSync(join(copy, APP, 'src', 'extract', 'noa-rules.ts'));
      rmSync(join(copy, APP, 'tsconfig.json'));
      assert.equal(checkAgainstCommit(copy, repo, sha).ok, false);
      assert.deepEqual(checkAgainstCommit(copy, repo, 'f'.repeat(40)), { ok: false, reason: 'the repo has no such sha' });
    });
  });

  it('NEGATIVE: prints dirty when package.json or tsconfig changes after pinning', () => {
    for (const settings of ['package.json', 'tsconfig.json']) {
      withCopy((copy, repo, sha) => {
        assert.equal(pin(copy, repo, sha).status, 0);
        writeFileSync(join(copy, APP, settings), '{}\n');
        assert.equal(treeSha(copy), `${sha.slice(0, 12)}-dirty`, settings);
      });
    }
  });
});

describe('the scorer script', () => {
  // CR-1's B5 on #846: a parse error quotes the file it choked on, so a failure says only where and what kind
  it('prints only the step and the error class when a document will not read', () => {
    const folder = mkdtempSync(join(tmpdir(), 'answer-key-'));
    try {
      mkdirSync(join(folder, 'a-document'));
      writeFileSync(join(folder, 'a-document', 'meta.json'), '{ "documentFamily": Pat Example owes tax }');
      const tree = join(import.meta.dirname, '..', '..', '..', '..', '..', '..');
      const script = join(import.meta.dirname, '..', '..', '..', 'scripts', 'score-answer-key.ts');
      const result = spawnSync(process.execPath, ['--no-warnings', script, '--base', tree, '--head', tree, '--folder', folder, '--out', join(folder, 'score.txt')], { encoding: 'utf8' });
      assert.equal(result.status, 4);
      assert.equal(result.stdout, '');
      assert.equal(result.stderr, 'failed while reading a folder document: SyntaxError\n');
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
