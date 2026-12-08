// Test support only. The SIN shapes #572 lists, and SIN-free numbers printed in the same shapes,
// each as the lines a page or a text puts them on. Built from CRA's published sample SIN.
import { SIN_TOKEN } from './sin-rule.ts';

export const SAMPLE_SIN = '046454286';

const piecesAt = (at: number): string => `${SAMPLE_SIN.slice(0, at)} ${SAMPLE_SIN.slice(at)}`;
const GROUPS = [SAMPLE_SIN.slice(0, 3), SAMPLE_SIN.slice(3, 6), SAMPLE_SIN.slice(6)];

export const LISTED_SHAPES: Array<[string, string[]]> = [
  ['a dotted one-word comb', [`SIN ${[...SAMPLE_SIN].join('.')}`]],
  ...[1, 2, 4, 5, 7, 8].map((at): [string, string[]] => [
    `two pieces with no divider after a SIN label, ${at}+${9 - at}`,
    [`SIN ${piecesAt(at)}`],
  ]),
  ['two pieces with no divider below a SIN label', ['Social insurance number', piecesAt(4)]],
  ['a bar stuck to the long piece', [`${SAMPLE_SIN.slice(0, 7)}| ${SAMPLE_SIN.slice(7)}`]],
  ['a bar stuck to the short piece', [`${SAMPLE_SIN.slice(0, 7)} |${SAMPLE_SIN.slice(7)}`]],
  ['a slash stuck to a piece', [`${SAMPLE_SIN.slice(0, 4)}/ ${SAMPLE_SIN.slice(4)}`]],
  ['an unrelated line between wrapped pieces', [`Name ${GROUPS[0]} ${GROUPS[1]}`, 'Jane Example', GROUPS[2]]],
  ['&nbsp with no ";" and digits after', [`${GROUPS[0]}&nbsp${GROUPS[1]} ${GROUPS[2]}`]],
  ['&nbsp; encoded three times', [GROUPS.join('&amp;amp;nbsp;')]],
  ['&nbsp; once', [GROUPS.join('&nbsp;')]],
  // #744
  ['a one-word comb joined by middle dots', [[...SAMPLE_SIN].join('·')]],
  ['a comb whose first box starts with an entity for zero', [`&#${[...SAMPLE_SIN].join(' ')}`]],
  ...['SIN number', 'S.I.N', 'N° d’assurance sociale', 'Soc. Ins. No.', 'Social insurance #'].map(
    (label): [string, string[]] => [`two pieces with no divider after "${label}"`, [`${label} ${piecesAt(4)}`]],
  ),
  ['two pieces with no divider, the SIN label six words back', [`SIN of the employee on file: ${piecesAt(4)}`]],
  // #754
  ['two pieces after a second label, the first one masked', [`SIN ${SIN_TOKEN} Spouse SIN ${piecesAt(4)}`]],
  ...['･', '⸱', 'ꞏ', '˙', '⁃', '‥', '◦', '∘', '٠'].map((mark): [string, string[]] => [
    `a one-word comb joined by "${mark}"`,
    [[...SAMPLE_SIN].join(mark)],
  ]),
  ...['.', ':', '*', '·', '•'].map((mark): [string, string[]] => [
    `a comb with a lone "${mark}" word between the boxes`,
    [[...SAMPLE_SIN].join(` ${mark} `)],
  ]),
  ...[['(', ')'], ['[', ']'], ['"', '"'], ['#', ''], ['*', ''], ['No.', '']].map(
    ([start, end]): [string, string[]] => [
      `a comb with "${start}${end}" stuck to its edge boxes`,
      [`${start}${[...SAMPLE_SIN].join(' ')}${end}`],
    ],
  ),
  ['a comb whose first box starts with an entity encoded twice', [`&amp;#${[...SAMPLE_SIN].join(' ')}`]],
  ['a one-word comb joined by "&#"', [[...SAMPLE_SIN].map((digit) => `&#${digit}`).join('')]],
  ['groups joined by &nbsp; encoded twelve times', [GROUPS.join(`&${'amp;'.repeat(12)}nbsp;`)]],
  ...['SIN¹', 'SIN²:', 'SIN (1)', 'SIN (box 3)', 'SIN of spouse 2:', 'S. I. N.', 'S I N', 'Soc.Ins.No.', 'Soc Ins No'].map(
    (label): [string, string[]] => [`two pieces with no divider after "${label}"`, [`${label} ${piecesAt(4)}`]],
  ),
  ['two pieces in brackets after a SIN label', [`SIN (${piecesAt(4)})`]],
  ['two pieces after a SIN label, a dollar sign stuck on', [`SIN $${piecesAt(4)}`]],
];

// Each joins to nine digits that pass the checksum, so only the money, business-number and label
// rules keep it; on a page, the line code and the amount stand in their own columns (#744).
export const NOT_A_SIN: Array<[string, string[]]> = [
  ['a line code and a whole-dollar amount', [`Total income ${piecesAt(5)}`]],
  ['a line code and an amount with its cents boxed', [`Total income ${piecesAt(5)} 00`]],
  ['an amount with a dollar sign', [`Refund $${piecesAt(4)}`]],
  ['a business number with its program account', [`Business number ${piecesAt(4)}RT0001`]],
  ['a SIN label a few words back', [`SIN ${SIN_TOKEN}`, `Total income ${piecesAt(5)}`]],
];

export const LABELLED_PIECES = piecesAt(4).split(' ');
