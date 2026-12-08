import { SIN_TOKEN } from './sin-rule.ts';

// #977: why a page was refused, kept beside its number. A stage, a code and a picture of what
// tripped the check: where digits, letters, spaces, bars and line ends sat. Never a digit, never
// a word of the page. README, "SIN gate".
export type RefusalStage = 'reader' | 'gate' | 'answer' | 'page';
export type RefusalCause = { code: string; shape: string };
export type PageRefusal = RefusalCause & { pageNumber: number; stage: RefusalStage };

const STAGES: readonly string[] = ['reader', 'gate', 'answer', 'page'];
const CODE = /^[a-z_]{1,60}$/;
// d a digit, a a letter, _ a space, | a bar, . any other mark, / a line end
const SHAPE = /^[da_|./]{0,80}$/;
const SHAPE_LENGTH = 80;

export const refusalCode = (words: string): string =>
  words
    .toLowerCase()
    .replace(/[^a-z]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60) || 'unknown';

export const digitPicture = (raw: string): string =>
  [...raw]
    .map((character) => {
      if (/\p{Nd}/u.test(character)) return 'd';
      if (/\p{L}/u.test(character)) return 'a';
      if (character === '\n') return '/';
      if (/\s/u.test(character)) return '_';
      return character === '|' || character === '¦' ? '|' : '.';
    })
    .join('')
    .replace(/_+/g, '_')
    .slice(0, SHAPE_LENGTH);

// What a masking step replaced, as pictures: the text between the parts both texts share. A text
// the two can't be lined up on gives no picture, never a guess.
const MOST_MASKS = 20;
export const maskedPictures = (before: string, after: string): string[] => {
  const kept = after.split(SIN_TOKEN);
  if (kept.length < 2 || kept.length > MOST_MASKS + 1) return [];
  const literal = (part: string): string => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const replaced = new RegExp(`^${kept.map(literal).join('([\\s\\S]+?)')}$`, 'u').exec(before);
  // a masked letter is a digit read as its look-alike: drawn as a digit, so no picture tells
  // which places were misread (CR-1 on #982)
  return (replaced?.slice(1) ?? [])
    .map(digitPicture)
    .filter((picture) => picture.includes('d'))
    .map((picture) => picture.replace(/a/g, 'd'));
};

// One refusal as one stored text: page, stage, code and shape with a space between (a shape holds
// no space). Undefined for anything off the alphabet.
export const refusalText = ({ pageNumber, stage, code, shape }: PageRefusal): string | undefined =>
  Number.isSafeInteger(pageNumber) && pageNumber > 0 && STAGES.includes(stage) && CODE.test(code) && SHAPE.test(shape)
    ? [pageNumber, stage, code, ...(shape === '' ? [] : [shape])].join(' ')
    : undefined;

export const parseRefusal = (text: string): PageRefusal | undefined => {
  const [page, stage, code, shape = '', ...rest] = text.split(' ');
  const refusal = { pageNumber: Number(page), stage: stage as RefusalStage, code: code ?? '', shape };
  return rest.length === 0 && /^[1-9][0-9]{0,4}$/.test(page) && refusalText(refusal) !== undefined ? refusal : undefined;
};
