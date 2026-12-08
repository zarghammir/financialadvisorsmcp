// #948, #956 (PM, 17 Nov; CR-1's Notes A and E on #949): for a value about to be kept the check
// is wider than the SIN rule. Digit groups next to each other that add up to nine digits, in any
// grouping, glued to a letter or not, with ANY mark or run of marks between them: whatever is
// neither a letter nor a digit. A letter parts them. For an amount the comma stays out: it is how
// an amount prints its thousands. It refuses more than SINs; refused is the safe side.
const chains = (separator: string): RegExp => new RegExp(String.raw`\p{Nd}+(?:${separator}+\p{Nd}+)*`, 'gu');
const TEXT_CHAIN = chains(String.raw`[^\p{L}\p{Nd}]`);
const AMOUNT_CHAIN = chains(String.raw`[^\p{L}\p{Nd},]`);
const SIN_DIGITS = 9;
// an amount's own cents, after its decimal point: or every amount from one million up would go
const POINT_CENTS = /(?<=\p{Nd})\.\p{Nd}{2}(?![\p{Nd}.])/gu;
// a letter in their place: it parts the digits before it from what follows
const CENTS_READ = 'c';

export const holdsNineDigits = (text: string, isAmount = false): boolean => {
  const read = isAmount ? text.replace(POINT_CENTS, CENTS_READ) : text;
  for (const chain of read.matchAll(isAmount ? AMOUNT_CHAIN : TEXT_CHAIN)) {
    const groups = [...chain[0].matchAll(/\p{Nd}+/gu)].map((group) => [...group[0]].length);
    for (let first = 0; first < groups.length; first += 1) {
      let total = 0;
      for (let last = first; last < groups.length && total < SIN_DIGITS; last += 1) {
        total += groups[last];
        if (total === SIN_DIGITS) return true;
      }
    }
  }
  return false;
};
