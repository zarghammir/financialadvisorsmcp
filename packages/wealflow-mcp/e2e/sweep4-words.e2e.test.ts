// Chat sweep 4 (#1381): Reject, Edit, the values read and Match read the same words for the same thing. Ways this
// could fail:
// - one path reads "last year", "two years ago", "l'an dernier", "FY2025" or two years, and another does not
// - Reject does not find a line by a typo, a French name or the old three-digit code, which the values read finds
// - Reject "all" or "everything" is answered as a line not waiting, instead of one value at a time
// - a line code typed with a comma or a space is joined into a code (never: it can be a SIN in pieces)
// - "the difference between" two lines finds nothing; "RP account" lists values; a typo year is said back
// - Edit's French province names are left out; Match searches a SIN; Match says nothing when no such form was read
// No real client data: the made-up demo family (Chen). No SIN in this file: test digits are built at run time.

process.env.WEALFLOW_MCP_DEMO = '';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerClientValues, DEMO_VALUE_SOURCE, DIFFERENCE_NOTE, readLineWords, readYearWords, SIN_LEFT_OUT, SPACED_CODE_NOTE, type ClientValuesAnswer } from '../src/client-values.ts';
import { handlePageToolCall } from '../src/pages.ts';
import { secretFor } from '../src/page-key.ts';
import { loadCheckList, REJECT_LINE_ALONE, REJECT_ON_PAGE, REJECT_ONE_AT_A_TIME, REJECT_ONE_YEAR, REJECT_SPACED_CODE, REJECT_YEAR_WORDS, rejectFromChat, rejectOnPage } from '../src/pages-data/check.ts';
import { loadEditForm, proposalFrom } from '../src/pages-data/edit.ts';
import { SIN_NOT_SEARCHED } from '../src/pages-data/client.ts';
import { loadMatch } from '../src/pages-data/match.ts';
import { resetDemoDecisions } from '../src/ui/demo/check.ts';
import { DEMO_IDS } from '../src/ui/demo/client.ts';
import { EDIT_OPEN_TOOL, EDIT_PAGE } from '../src/ui/pages/edit.ts';
import { MATCH_OPEN_TOOL, MATCH_PAGE } from '../src/ui/pages/match.ts';
import { contextFor, DEMO, STATE_DIR, withDemoEnv } from './page-harness.ts';

const NOW = new Date('2026-12-09T12:00:00Z');
const SECRET = secretFor(STATE_DIR);
const demo = () => contextFor('http://127.0.0.1:9', true);
const NINE = Array.from({ length: 9 }, (_, at) => String(at + 1)).join('');
const grouped = (sizes: number[], gap: string): string => {
  let at = 0;
  return sizes.map((size) => { const part = NINE.slice(at, at + size); at += size; return part; }).join(gap);
};
const values = async (client: string, line: string, year?: string): Promise<ClientValuesAnswer> =>
  answerClientValues(DEMO_VALUE_SOURCE, { client, line, ...(year === undefined ? {} : { year }) }, 20000, NOW);
const said = (answer: ClientValuesAnswer): string => ('notes' in answer ? answer.notes.join(' | ') : JSON.stringify(answer));

// ---------- the shared readers ----------

test('readYearWords: one reader for year words, in English and French; a number no year is told from words', () => {
  const years = (text: string) => { const read = readYearWords(text, NOW); return 'years' in read ? read.years : read; };
  assert.deepEqual(years('last year'), [2025]);
  assert.deepEqual(years("l'an dernier"), [2025]);
  assert.deepEqual(years('l’an passé'), [2025]);
  assert.deepEqual(years('two years ago'), [2024]);
  assert.deepEqual(years('il y a deux ans'), [2024]);
  assert.deepEqual(years('FY2025'), [2025]);
  assert.deepEqual(years('2024 and 2025'), [2024, 2025]);
  assert.deepEqual(years('2025.'), [2025]);
  assert.deepEqual(years(''), []);
  assert.deepEqual(years('2205'), { notYear: 'digits' });
  assert.deepEqual(years('banana'), { notYear: 'words' });
  assert.deepEqual(readYearWords('next year', NOW), { years: [], said: [], next: true });
});

test('readLineWords: one reader for line words; a spaced code, a SIN and "everything" are told apart, never joined', () => {
  const codes = (text: string) => { const read = readLineWords('person', text, NOW); return read.read === 'line' ? read.codes : read.read; };
  assert.deepEqual(codes('taxable income'), ['26000']);
  assert.deepEqual(codes('taxable incom'), ['26000']);
  assert.deepEqual(codes('revenu total'), ['15000']);
  assert.deepEqual(codes('150'), ['15000']);
  assert.deepEqual(codes('line 15000'), ['15000']);
  assert.equal(codes('all'), 'everything');
  assert.equal(codes('everything'), 'everything');
  for (const spaced of ['15,000', '15 000', '#15 000', 'line 15 000', '123 777']) assert.equal(codes(spaced), 'spaced', spaced);
  // two old codes with a space between are two lines, as the values read takes them
  assert.deepEqual(codes('150 260'), ['15000', '26000']);
  for (const sin of [grouped([3, 3, 3], ' '), grouped([3, 3, 3], '-'), NINE]) assert.equal(codes(sin), 'sin');
  assert.equal(codes('colour'), 'none');
});

// ---------- Reject, with no pages (reject_value) ----------

test('reject_value reads the line and the year as the values read does; nothing is changed by the first call', async () => {
  resetDemoDecisions();
  try {
    const config = demo().config;
    const ask = async (line: string, year?: string) =>
      rejectFromChat(config, { client: 'Lin Chen', line, ...(year === undefined ? {} : { year }) }, SECRET, DEMO, undefined, NOW.getTime());
    for (const [line, year, code] of [['26000', 'last year', '26000'], ['taxable income', "l'an dernier", '26000'], ['taxable incom', undefined, '26000'],
      ['revenu total', undefined, '15000'], ['150', undefined, '15000'], ['15000', 'FY2025', '15000']] as const) {
      const answer = await ask(line, year);
      assert.equal(answer.confirmNeeded, true, `${line} ${year}: ${answer.message}`);
      assert.deepEqual([answer.value?.line, answer.value?.year], [code, '2025'], `${line} ${year}`);
    }
    for (const line of ['all', 'everything', 'every line']) assert.deepEqual(await ask(line), { rejected: false, message: REJECT_ONE_AT_A_TIME }, line);
    for (const line of ['15,000', '15 000']) assert.deepEqual(await ask(line), { rejected: false, message: REJECT_SPACED_CODE }, line);
    assert.deepEqual(await ask('26000', 'sometime'), { rejected: false, message: REJECT_YEAR_WORDS });
    // a typed number that is no year, or a form that is no form's name, is never said back; the ones waiting are named
    assert.equal((await ask('26000', '2205')).message, 'Lin Chen has no value of that line waiting for that year; the years waiting are 2025. Nothing was changed.');
    assert.equal((await ask('26000', 'FY2023')).message, 'Lin Chen has no value of that line waiting for that year; the years waiting are 2025. Nothing was changed.');
    // a number beside the line, or two years, is asked again, nothing said back; "last year" beside the line is the year
    for (const line of ['line 26000 and 2023', 'line 26000 for 2025', '260 and 123', 'taxable income $58,060']) {
      assert.deepEqual(await ask(line), { rejected: false, message: REJECT_LINE_ALONE }, line);
    }
    assert.deepEqual(await ask('26000', '2024 and 2025'), { rejected: false, message: REJECT_ONE_YEAR });
    assert.equal((await ask('taxable income two years ago')).message, 'Lin Chen has no value of that line waiting for that year; the years waiting are 2025. Nothing was changed.');
    assert.equal((await ask('taxable income last year')).confirmNeeded, true);
    const typedForm = await rejectFromChat(config, { client: 'Lin Chen', line: '26000', form: NINE.slice(4) }, SECRET, DEMO, undefined, NOW.getTime());
    assert.equal(typedForm.message, 'Lin Chen has no value of that line waiting on that form; the forms waiting are T1 2025. Nothing was changed.');
    const namedForm = await rejectFromChat(config, { client: 'Lin Chen', line: '26000', form: 'NOA 2025' }, SECRET, DEMO, undefined, NOW.getTime());
    assert.equal(namedForm.message, 'Lin Chen has no value of that line waiting on NOA 2025; the forms waiting are T1 2025. Nothing was changed.');
    // "the difference between" two lines names both, never "no line"
    assert.match(String((await ask('the difference between 15000 and 26000')).message), /^2 values of those lines are waiting: /);
    for (const sin of [grouped([3, 3, 3], ' '), grouped([3, 3, 3], '-')]) {
      const answer = await ask(`line ${sin}`);
      assert.deepEqual(answer, { rejected: false, message: `${SIN_LEFT_OUT} Nothing was changed.` });
      assert.ok(!JSON.stringify(answer).includes(NINE.slice(0, 3)), 'no digit of it is said back');
    }
  } finally {
    resetDemoDecisions();
  }
});

// ---------- Reject, on the Check values page ----------

test('Check values page: the same words open the reject question on the same row as reject_value', async () => {
  resetDemoDecisions();
  try {
    const list = await loadCheckList(demo().config, { kind: 'person', id: DEMO_IDS.lin }, 'Lin Chen', DEMO);
    const rowOf = (code: string) => list.rows.find((row) => row.code === code)?.id;
    for (const [line, year, code] of [['26000', 'last year', '26000'], ['taxable incom', undefined, '26000'], ['revenu total', undefined, '15000'],
      ['150', undefined, '15000'], ['15000', 'FY2025', '15000'], ['taxable income', "l'an dernier", '26000']] as const) {
      for (const kind of ['person', undefined] as const) {
        const asked = rejectOnPage(list, { line, ...(year === undefined ? {} : { year }) }, kind, NOW);
        assert.equal(asked.note, REJECT_ON_PAGE, `${line} ${year} ${kind}: ${asked.note}`);
        assert.equal(asked.reject?.row, rowOf(code), `${line} ${year} ${kind}`);
      }
    }
    assert.equal(rejectOnPage(list, { line: 'everything' }, 'person', NOW).note, REJECT_ONE_AT_A_TIME);
    assert.equal(rejectOnPage(list, { line: '15,000' }, 'person', NOW).note, REJECT_SPACED_CODE);
    assert.equal(rejectOnPage(list, { line: '15,000' }, 'person', NOW).reject, undefined);
    // the client's kind is the one read: a company's reading of the words finds no person's line
    assert.match(rejectOnPage(list, { line: 'taxable incom' }, 'company', NOW).note, /^Lin Chen has no line waiting to check by that code or name\./);
  } finally {
    resetDemoDecisions();
  }
});

// ---------- the values read ----------

test('values read: "the difference between" lists both lines with a note; RP account is a business number; a typo year is not said back', async () => {
  const difference = await values('Wei Chen', 'difference between net income and taxable income', '2025');
  assert.equal(difference.found, 'client');
  const names = 'rows' in difference ? difference.rows.map((row) => row.name) : [];
  assert.ok(names.includes('Net income') && names.includes('Taxable income'), said(difference));
  assert.ok(said(difference).includes(DIFFERENCE_NOTE), said(difference));
  assert.ok(!said(await values('Wei Chen', 'net income and taxable income', '2025')).includes(DIFFERENCE_NOTE), 'no difference asked, no note');
  for (const line of ['RP account', 'rc program account', 'RT accounts']) assert.equal((await values('Chen Holdings', line)).found, 'business number', line);
  const typo = await values('Wei Chen', 'total income', '2205');
  assert.ok(said(typo).includes('The year asked is not a tax year on file for this client: its documents are for 2025, 2024.'), said(typo));
  assert.ok(!JSON.stringify(typo).includes('2205'), 'the typed number is not said back');
  assert.ok('rows' in typo && typo.rows.length === 0 && 'notes' in typo && typo.notes.length === 1, said(typo));
  // a SIN in the line beside a typo year is still said to be left out
  const both = await values('Wei Chen', `total income ${grouped([3, 3, 3], ' ')}`, '2205');
  assert.ok(said(both).includes(SIN_LEFT_OUT) && said(both).includes('The year asked is not a tax year on file'), said(both));
  assert.ok(!JSON.stringify(both).includes(NINE.slice(0, 3)), 'no digit of it is said back');
});

test('values read: French last year and two years ago', async () => {
  const french = await values('Wei Chen', "revenu total de l'an dernier");
  assert.ok('rows' in french && french.rows.length > 0 && french.rows.every((row) => row.line === '15000' && row.taxYear === 2025), said(french));
  const back = await values('Wei Chen', 'total income two years ago');
  assert.ok('rows' in back && back.rows.length > 0 && back.rows.every((row) => row.line === '15000' && row.taxYear === 2024), said(back));
  // "line 15 000" keeps the spaced-code hint of #1383
  const spaced = await values('Wei Chen', 'line 15 000');
  assert.deepEqual('notes' in spaced ? spaced.notes : [], [SPACED_CODE_NOTE]);
});

// ---------- Edit ----------

test('Edit: FY, two years ago and French last year pick the same value; two years ask for one at a time', async () => {
  const pick = async (year: string, line = 'total income') => {
    const proposal = proposalFrom({ line, year, value: '79950' }, 'person', NOW);
    const form = await loadEditForm(demo().config, { kind: 'person', id: DEMO_IDS.wei }, proposal.ask, DEMO);
    assert.ok(form !== undefined);
    return { proposal, chosen: form.values.filter((value) => form.match.includes(value.factId)) };
  };
  for (const [year, wanted] of [['FY2024', '2024'], ['two years ago', '2024'], ["l'an dernier", '2025'], ['last year', '2025']]) {
    const { chosen } = await pick(year);
    assert.ok(chosen.length > 0 && chosen.every((value) => value.code === '15000' && value.year === wanted), `${year}: ${JSON.stringify(chosen)}`);
  }
  for (const line of ['150', 'revenu total', 'total incom']) {
    const { chosen } = await pick('2024', line);
    assert.ok(chosen.length > 0 && chosen.every((value) => value.code === '15000' && value.year === '2024'), `${line}: ${JSON.stringify(chosen)}`);
  }
  // the page's own load passes the ask back as it was: the same reader narrows it
  const raw = await loadEditForm(demo().config, { kind: 'person', id: DEMO_IDS.wei }, { line: 'total income', year: 'FY2024' }, DEMO);
  const rawChosen = raw?.values.filter((value) => raw.match.includes(value.factId)) ?? [];
  assert.ok(rawChosen.length > 0 && rawChosen.every((value) => value.year === '2024'), JSON.stringify(rawChosen));
  const difference = await pick('2025', 'the difference between total income and taxable income');
  assert.deepEqual([...new Set(difference.chosen.map((value) => value.code))].sort(), ['15000', '26000'], JSON.stringify(difference.chosen));
  assert.deepEqual((await pick('2024 and 2025')).chosen, [], 'two years pick no value');
  assert.equal((await pick('banana')).proposal.yearUnread, 'banana');
  assert.equal((await pick('2024')).proposal.yearUnread, undefined);
  const text = async (args: Record<string, unknown>) =>
    withDemoEnv(true, async () => String((await handlePageToolCall([EDIT_PAGE], EDIT_OPEN_TOOL, args, demo())).content[0].text));
  const fy = await text({ client: 'Wei Chen', line: 'total income', year: 'FY2024', value: '79950' });
  assert.ok(fy.includes('line 15000 total income (T1 2024)') && !fy.includes('FY2024'), fy);
  const fyTypo = await text({ client: 'Wei Chen', line: 'total income', year: 'FY2205', value: '79950' });
  assert.ok(fyTypo.includes('The year asked was not read as a tax year') && !fyTypo.includes('2205'), fyTypo);
  const dotTypo = await text({ client: 'Wei Chen', line: 'total income', year: '２０１９', value: '79950' });
  assert.ok(dotTypo.includes('That year is not a tax year on file for Wei Chen.') && !/[0-9０-９]{4} is not/.test(dotTypo), dotTypo);
  const words = await text({ client: 'Wei Chen', line: 'total income', year: 'two years ago', value: '79950' });
  assert.ok(words.includes(`"two years ago" was read as ${new Date().getFullYear() - 2}.`), words);
  const two = await text({ client: 'Wei Chen', line: 'total income', year: '2024 and 2025', value: '79950' });
  assert.ok(two.includes('More than one year was asked: one value is changed at a time'), two);
  const unread = await text({ client: 'Wei Chen', line: 'total income', year: 'sometime', value: '79950' });
  assert.ok(unread.includes('The year asked was not read as a tax year, so values of every year are shown.'), unread);
});

test('Edit: a province named in French fills its code', async () => {
  for (const [said, code] of [['Colombie-Britannique', 'BC'], ['Nouvelle-Écosse', 'NS'], ['Nouveau-Brunswick', 'NB'], ['Île-du-Prince-Édouard', 'PE'],
    ['Terre-Neuve-et-Labrador', 'NL'], ['Territoires du Nord-Ouest', 'NT']]) {
    assert.equal(proposalFrom({ province: said }, 'company', NOW).details.province, code, said);
  }
});

// ---------- Match ----------

test('Match: a SIN typed as the document is never searched; a form and year none has is said plainly', async () => {
  for (const sin of [grouped([3, 3, 3], '-'), grouped([3, 3, 3], ' '), NINE, `${'x'.repeat(116)} ${NINE}`]) {
    const view = await loadMatch(demo().config, { document: sin }, DEMO);
    assert.deepEqual(view, { view: 'none', message: SIN_NOT_SEARCHED });
  }
  const text = async (document: string) =>
    withDemoEnv(true, async () => String((await handlePageToolCall([MATCH_PAGE], MATCH_OPEN_TOOL, { document }, demo())).content[0].text));
  const none = await text('T1 2023');
  assert.ok(none.includes('No T1 2023 has been read in WealFlow, on a client or not.'), none);
  assert.ok(!(await text('T1 2025')).includes('has been read in WealFlow, on a client or not'));
  assert.ok(!(await text('NOA 2024')).includes('has been read in WealFlow, on a client or not'));
  // decided by the form and the year alone: a client's name or other words beside one on file change nothing
  for (const document of ['T1 2025 Wei', 'Wei Chen T1 2025', 'T1 2024 Lin Chen', 'NOA 2025 Zed', 'T1 2025 for Zed Quill']) {
    assert.ok(!(await text(document)).includes('has been read in WealFlow, on a client or not'), document);
  }
  assert.ok((await text('Wei Chen T1 2023')).includes('No T1 2023 has been read in WealFlow, on a client or not.'));
  // another number beside the year: nothing is said, so no part of it is said back
  for (const document of ['T1 2023 and 56789', `T1 ${'y'.repeat(116)} 2023 56789`]) assert.ok(!(await text(document)).includes('has been read in WealFlow'), document);
  // through the opener too, a SIN past the first 120 characters is refused
  assert.equal(await text(`T1 ${'y'.repeat(116)} ${grouped([3, 3, 3], ' ')}`), SIN_NOT_SEARCHED);
  // a year later than this one is not said back
  const later = await text(`T1 ${new Date().getFullYear() + 3}`);
  assert.ok(later.includes('No T1 for that year has been read in WealFlow, on a client or not.'), later);
});
