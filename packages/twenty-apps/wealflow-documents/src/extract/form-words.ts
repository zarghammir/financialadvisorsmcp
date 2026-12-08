import { pythonStrip } from './python-text.ts';

// main's extract/form_words.py: a form's word as both sides count it, the T2 continuation page
// rule and the per-schedule word list (codes/t2-words.json).

// lowercase letters, an apostrophe or a hyphen inside
const WORD = /^[a-zà-ÿ][a-zà-ÿ'-]*$/;
const EDGE = /^[.:,;()?]+|[.:,;()?]+$/g;

// undefined when it is no word: a number, a code, a symbol, a word with a digit or a curly apostrophe
export const formWord = (text: string): string | undefined => {
  const word = pythonStrip(text).replace(EDGE, '').toLowerCase();
  return WORD.test(word) ? word : undefined;
};
