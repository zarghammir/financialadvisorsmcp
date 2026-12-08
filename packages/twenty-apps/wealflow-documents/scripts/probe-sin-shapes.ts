import { gateRequest, SinGateRefusedError } from '../src/sin-gate/gate.ts';
import { redactPage } from '../src/sin-gate/redact.ts';
import { replayNetwork } from '../src/sin-gate/replay.ts';
import { luhnOk } from '../src/sin-gate/sin-rule.ts';
import { type PageWord, sinWordIndexes } from '../src/sin-gate/views.ts';
import { OCR_PRICE_VARIABLE } from '../src/ocr/ocr-price.ts';
import { OCR_MODEL, OCR_PATH, readPageText } from '../src/ocr/read-page-text.ts';

// #572: each listed SIN shape through the gate as it is, three ways: an outside call's text body,
// a page's words (what the redactor blacks out), and an OCR answer (what is stored). The SINs are
// made here from seeded digits; only shape names and counts are printed, never a digit.
// Run from the app: node scripts/probe-sin-shapes.ts

const SINS = 25;

const seededRandom = (seed: number): (() => number) => {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
};

const syntheticSins = (): string[] => {
  const random = seededRandom(572);
  const sins: string[] = [];
  while (sins.length < SINS) {
    const eight = Array.from({ length: 8 }, () => String(Math.floor(random() * 10))).join('');
    const check = [...'0123456789'].find((digit) => luhnOk(`${eight}${digit}`));
    if (check !== undefined) sins.push(`${eight}${check}`);
  }
  return sins;
};

// A shape: the text as lines (the page puts each on its own line), built from one SIN.
type Shape = { name: string; lines: (sin: string) => string[] };

const cut = (sin: string, at: number[]): string[] => {
  const pieces: string[] = [];
  let from = 0;
  for (const to of [...at, sin.length]) {
    pieces.push(sin.slice(from, to));
    from = to;
  }
  return pieces;
};

const SHAPES: Shape[] = [
  { name: 'control: plain run', lines: (sin) => [sin] },
  { name: 'control: 3-3-3 with spaces', lines: (sin) => [cut(sin, [3, 6]).join(' ')] },
  { name: '1 dotted one-word comb', lines: (sin) => [[...sin].join('.')] },
  ...[1, 2, 3, 4, 5, 6, 7, 8].map((at) => ({
    name: `2 two pieces, no divider, after a SIN label, ${at}+${9 - at}`,
    lines: (sin: string) => [`SIN ${cut(sin, [at]).join(' ')}`],
  })),
  { name: '2 two pieces, no divider, label on the line above, 4+5', lines: (sin) => ['Social insurance number', cut(sin, [4]).join(' ')] },
  // unlabelled, a T1's line code and a whole-dollar amount have this shape: in text and across a
  // page's table columns it is left on purpose (#744)
  { name: '#744 two pieces, no label, 4+5 (text: by design)', lines: (sin) => [cut(sin, [4]).join(' ')] },
  { name: 'by design: two pieces, no label, 4+5 in two table columns', lines: (sin) => [cut(sin, [4]).join('\t')] },
  { name: '#744 one-word comb joined by middle dots', lines: (sin) => [[...sin].join('·')] },
  { name: '#744 comb whose first box starts with "&#"', lines: (sin) => [`&#${[...sin].join(' ')}`] },
  ...['SIN number', 'S.I.N', 'N° d’assurance sociale', 'Soc. Ins. No.', 'Social insurance #'].map((label) => ({
    name: `#744 label "${label}" then 4+5`,
    lines: (sin: string) => [`${label} ${cut(sin, [4]).join(' ')}`],
  })),
  { name: '#744 label six words back, then 4+5', lines: (sin) => [`SIN of the employee on file: ${cut(sin, [4]).join(' ')}`] },
  { name: '3 bar stuck to the long piece (7 digits, bar, 2)', lines: (sin) => [`${sin.slice(0, 7)}| ${sin.slice(7)}`] },
  { name: '3 bar stuck to the short piece (7, bar, 2 digits)', lines: (sin) => [`${sin.slice(0, 7)} |${sin.slice(7)}`] },
  { name: '3 slash stuck (4 digits, slash, 5)', lines: (sin) => [`${sin.slice(0, 4)}/ ${sin.slice(4)}`] },
  {
    name: '5 an unrelated line between wrapped pieces',
    lines: (sin) => [`Name ${cut(sin, [3, 6]).slice(0, 2).join(' ')}`, 'Jane Example', sin.slice(6)],
  },
  { name: 'control: wrapped pieces, no line between', lines: (sin) => [`Name ${sin.slice(0, 6)}`, sin.slice(6)] },
  { name: '6 &nbsp with no ";" and digits after', lines: (sin) => [`${sin.slice(0, 3)}&nbsp${sin.slice(3, 6)} ${sin.slice(6)}`] },
  { name: '6 &amp;amp;nbsp; (three times encoded)', lines: (sin) => [cut(sin, [3, 6]).join('&amp;amp;nbsp;')] },
  { name: '6 &nbsp; once (the OCR answer already caught it)',lines: (sin) => [cut(sin, [3, 6]).join('&nbsp;')] },
  { name: '#754 N1: a second label after a masked SIN, then 4+5', lines: (sin) => [`SIN ***-***-*** Spouse SIN ${cut(sin, [4]).join(' ')}`] },
  ...['･', '⸱', 'ꞏ', '˙', '⁃', '‥', '◦', '∘', '٠'].map((mark) => ({
    name: `#754 one-word comb joined by "${mark}"`,
    lines: (sin: string) => [[...sin].join(mark)],
  })),
  ...['.', ':', '*', '·', '•'].map((mark) => ({
    name: `#754 comb with a lone "${mark}" word between the boxes`,
    lines: (sin: string) => [[...sin].join(` ${mark} `)],
  })),
  ...[['(', ')'], ['[', ']'], ['"', '"'], ['#', ''], ['*', ''], ['No.', '']].map(([start, end]) => ({
    name: `#754 comb with "${start}${end}" stuck to its edge boxes`,
    lines: (sin: string) => [`${start}${[...sin].join(' ')}${end}`],
  })),
  { name: '#754 comb whose first box starts with "&amp;#"', lines: (sin) => [`&amp;#${[...sin].join(' ')}`] },
  { name: '#754 one-word comb joined by "&#"', lines: (sin) => [[...sin].map((digit) => `&#${digit}`).join('')] },
  { name: '#754 &nbsp; encoded twelve times', lines: (sin) => [cut(sin, [3, 6]).join(`&${'amp;'.repeat(12)}nbsp;`)] },
  ...['SIN¹', 'SIN²:', 'SIN (1)', 'SIN (box 3)', 'SIN of spouse 2:', 'S. I. N.', 'S I N', 'Soc.Ins.No.', 'Soc Ins No'].map((label) => ({
    name: `#754 label "${label}" then 4+5`,
    lines: (sin: string) => [`${label} ${cut(sin, [4]).join(' ')}`],
  })),
  { name: '#754 label then 4+5 in brackets', lines: (sin) => [`SIN (${cut(sin, [4]).join(' ')})`] },
  { name: '#754 label then 4+5, a "$" stuck on', lines: (sin) => [`SIN $${cut(sin, [4]).join(' ')}`] },
  // main's money rule: unlabelled, money beside or stuck on keeps the pieces an amount (#754 asks first)
  { name: 'main\'s rule: no label, "$" stuck on 4+5', lines: (sin) => [`$${cut(sin, [4]).join(' ')}`] },
  { name: 'main\'s rule: no label, "$" word before 4+5', lines: (sin) => [`$ ${cut(sin, [4]).join(' ')}`] },
  { name: '#754 no label, "$" stuck on 3-3-3 (as with a "$" word)', lines: (sin) => [`$${cut(sin, [3, 6]).join(' ')}`] },
  { name: '#754 no label, "$" stuck on 9 boxes (as with a "$" word)', lines: (sin) => [`$${[...sin].join(' ')}`] },
  { name: 'left: two unrelated lines between wrapped pieces', lines: (sin) => [`SIN ${sin.slice(0, 6)}`, 'Jane', 'Example', sin.slice(6)] },
  { name: 'left: &nbspx (a letter between the groups)', lines: (sin) => [cut(sin, [3, 6]).join('&nbspx')] },
  { name: 'left: label nine words back', lines: (sin) => [`SIN of the employee named on this form below: ${cut(sin, [4]).join('\t')}`] },
];

const digitsOf = (text: string): string => text.replace(/[^0-9]/g, '');

// Text: shows the SIN if its nine digits are still in the text that would leave.
const textShows = (lines: string[], sin: string): 'shows' | 'masked' | 'refused' => {
  try {
    const gated = gateRequest(
      {
        requestId: 'probe',
        destination: 'mistral',
        path: '/v1/chat/completions',
        body: { model: 'mistral-small-latest', messages: [{ role: 'user', content: lines.join('\n') }] },
      },
      { info: () => undefined },
    );
    return digitsOf(gated.body ?? '').includes(sin) ? 'shows' : 'masked';
  } catch (error) {
    if (error instanceof SinGateRefusedError) return 'refused';
    throw error;
  }
};

// Page: shows the SIN if the words left unmarked, in reading order, still hold its nine digits.
// Words are 100px wide and 20px apart; a tab starts a table column 300px further on.
const pageShows = (lines: string[], sin: string): 'shows' | 'masked' => {
  const words: PageWord[] = lines.flatMap((line, lineIndex) => {
    let left = -120;
    return line.split(/(?= |\t)/).map((part, wordIndex) => {
      left += part.startsWith('\t') ? 420 : 120;
      return {
        id: `w${lineIndex}-${wordIndex}`,
        text: part.trim(),
        line: `l${lineIndex}`,
        box: [left, lineIndex * 20, left + 100, lineIndex * 20 + 12] as const,
      };
    });
  });
  const marked = sinWordIndexes(words);
  const shown = words.filter((_, index) => !marked.has(index)).map((word) => word.text).join(' ');
  return digitsOf(shown).includes(sin) ? 'shows' : 'masked';
};

const PAGE = (() => {
  const { dataUrl } = redactPage({
    width: 40,
    height: 30,
    pixels: new Uint8Array(40 * 30 * 4).fill(255),
    words: [{ id: 'w0', text: 'Statement', line: 'l1', box: [2, 2, 20, 8] }],
  });
  return { pageNumber: 1, dataUrl, widthPx: 40, heightPx: 30, words: [] };
})();

// OCR answer: a recorded answer (no network, no spend) whose markdown is the shape.
const answerShows = async (lines: string[], sin: string): Promise<'shows' | 'masked'> => {
  const body = { pages: [{ index: 0, markdown: lines.join('\n'), dimensions: { width: 40, height: 30 }, blocks: [] }], model: OCR_MODEL, usage_info: { pages_processed: 1 } };
  const network = replayNetwork([{ destination: 'mistral', method: 'POST', path: OCR_PATH, status: 200, body: JSON.stringify(body) }]);
  const text = await readPageText(PAGE, 'probe', {
    network,
    environment: { [OCR_PRICE_VARIABLE]: '0.002' },
    logger: { info: () => undefined },
  });
  return digitsOf(text.text).includes(sin) ? 'shows' : 'masked';
};

const main = async (): Promise<void> => {
  const sins = syntheticSins();
  const count = (results: string[], value: string): number => results.filter((result) => result === value).length;
  console.log(`SIN shapes through the gate (${sins.length} synthetic SINs each; shows = the nine digits got through)`);
  console.log('| Shape | Text body | Page words | OCR answer |');
  console.log('|---|---|---|---|');
  for (const shape of SHAPES) {
    const text: string[] = [];
    const page: string[] = [];
    const answer: string[] = [];
    for (const sin of sins) {
      const lines = shape.lines(sin);
      text.push(textShows(lines, sin));
      page.push(pageShows(lines, sin));
      answer.push(await answerShows(lines, sin));
    }
    const cell = (results: string[]): string => {
      const shows = count(results, 'shows');
      const refused = count(results, 'refused');
      const showing = shows === 0 ? `0/${sins.length} show` : `**${shows}/${sins.length} show**`;
      return refused === 0 ? showing : `${showing}, ${refused} refused`;
    };
    console.log(`| ${shape.name} | ${cell(text)} | ${cell(page)} | ${cell(answer)} |`);
  }
};

await main();
