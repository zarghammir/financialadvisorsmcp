// A port of the organisation half of main's matching/names.py (WF-60, match-policy-v1), with #607's
// fix: "limitee" (Limitée) is a legal-form word too. Kept in step with main by its tests.

export const ORG_SUFFIXES: ReadonlySet<string> = new Set([
  'inc',
  'incorporated',
  'ltd',
  'limited',
  'ltee',
  'limitee',
  'corp',
  'corporation',
  'co',
  'company',
  'llc',
  'llp',
  'lp',
  'plc',
  'enr',
]);

// Also stripped when OCR glued them to the word before ("HoldingsInc."). "co" and the two-letter
// forms never are: too many names end that way.
export const GLUED_ORG_SUFFIXES = ['incorporated', 'corporation', 'limited', 'limitee', 'corp', 'ltee', 'inc', 'ltd'] as const;

const JOINERS = /['’‐‑–-]/g;
const SPLIT = /[^0-9a-z]+/;
const MIN_GLUED_STEM_LENGTH = 3;

export const ORG_NAME_RESULTS = {
  FULL: 'name_full',
  FUZZY: 'name_fuzzy',
  DIFFERS: 'name_differs',
  NO_SIGNAL: 'no_signal',
} as const;

export type OrgNameResult = (typeof ORG_NAME_RESULTS)[keyof typeof ORG_NAME_RESULTS];

// Python's casefold turns ß into ss; toLowerCase doesn't.
export const foldName = (text: string): string[] =>
  text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .replace(JOINERS, '')
    .split(SPLIT)
    .filter((token) => token !== '');

export const orgName = (name: string): string => {
  let tokens = foldName(name);
  while (tokens.length > 1 && ORG_SUFFIXES.has(tokens[tokens.length - 1])) tokens = tokens.slice(0, -1);
  const joined = tokens.join('');
  for (const suffix of GLUED_ORG_SUFFIXES) {
    if (joined.endsWith(suffix) && joined.length - suffix.length >= MIN_GLUED_STEM_LENGTH) {
      return joined.slice(0, -suffix.length);
    }
  }
  return joined;
};

// Optimal string alignment: insert, delete, substitute, and a swap of two neighbours.
export const osaDistance = (first: string, second: string): number => {
  if (first === second) return 0;
  let beforePrevious: number[] = [];
  let previous = Array.from({ length: second.length + 1 }, (_, index) => index);
  for (let row = 1; row <= first.length; row += 1) {
    const current = [row, ...new Array<number>(second.length).fill(0)];
    for (let column = 1; column <= second.length; column += 1) {
      const cost = first[row - 1] === second[column - 1] ? 0 : 1;
      current[column] = Math.min(previous[column] + 1, current[column - 1] + 1, previous[column - 1] + cost);
      const swapped = row > 1 && column > 1 && first[row - 1] === second[column - 2] && first[row - 2] === second[column - 1];
      if (swapped) current[column] = Math.min(current[column], beforePrevious[column - 2] + 1);
    }
    beforePrevious = previous;
    previous = current;
  }
  return previous[second.length];
};

export const fuzzyAllowance = (length: number): number => (length >= 14 ? 2 : length >= 8 ? 1 : 0);

export const compareOrgNames = (documentName: string, candidateName: string): OrgNameResult => {
  const mine = orgName(documentName);
  const theirs = orgName(candidateName);
  if (mine === '' || theirs === '') return ORG_NAME_RESULTS.NO_SIGNAL;
  if (mine === theirs) return ORG_NAME_RESULTS.FULL;
  return osaDistance(mine, theirs) <= fuzzyAllowance(Math.min(mine.length, theirs.length))
    ? ORG_NAME_RESULTS.FUZZY
    : ORG_NAME_RESULTS.DIFFERS;
};
