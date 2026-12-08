// No imports: the portfolio's read builds its filter from these too.

// #1256: how the AI chat's asked words find a stored value. Before, the asked text had to sit inside the
// field's name as one piece, so "RRSP room" found nothing. Now each asked word is looked for on its own.

// Words that say nothing about which value is meant.
const STOP_WORDS: ReadonlySet<string> = new Set([
  'a', 'an', 'the', 'of', 'for', 'on', 'in', 'at', 'to', 'from', 'and', 'or', 'is', 'are', 'was', 'were', 'be',
  'my', 'his', 'her', 'their', 'our', 'your', 'this', 'that', 'what', 'which', 'how', 'much', 'many', 'does',
  'did', 'do', 'has', 'have', 'had', 'left', 'remaining', 'client', 'clients', 'person', 'value', 'values',
  'amount', 'amounts', 'year', 'years', 'line', 'lines', 'number', 'show', 'me', 'give', 'tell', 'about',
  // #1256 follow-up (review P2-1): what the client did with a value names no other value
  'claimed', 'claim', 'claims', 'deducted', 'reported', 'paid', 'filed', 'assessed', 'declared', 'got', 'get',
  // #1256 re-review of #1260: words that compare two years or an amount name no value
  'vs', 'versus', 'compare', 'compared', 'between', 'over', 'under', 'above', 'below', 'than', 'more', 'less',
]);

// #1256 follow-up (review P2-1): a year typed into the words ("total income 2024") is the year asked,
// never a word to find. A line code has five digits, so it is never taken for a year.
const YEAR_WORD = /^(19|20)[0-9]{2}$/;
// export const splitYear = (field: string): { field: string; year: number | undefined } => {
//   const year = /(?:^|[^0-9])((?:19|20)[0-9]{2})(?![0-9])/.exec(field)?.[1];
//   if (year === undefined) return { field, year: undefined };
//   const rest = field.replace(new RegExp(`(^|[^0-9])${year}(?![0-9])`), '$1').replace(/\s+/g, ' ').trim();
//   return { field: rest, year: Number(year) };
// };
// #1256 re-review of #1260: only a plausible tax year (2000-2099) standing on its own is a year.
// Never part of an amount ("$2000", "2,000", "2000.00"), never a line code, and never a number
// being compared ("over 2000", "more than 2050").
const YEAR_TOKEN = /(^|[\s(])(20[0-9]{2})(?=$|[\s),?!;:]|\.(?![0-9]))/g;
const COMPARING: ReadonlySet<string> = new Set(['over', 'under', 'above', 'below', 'than', 'exceeding', 'exceeds', 'least', 'most']);
export const splitYears = (field: string): { field: string; years: number[] } => {
  const years: number[] = [];
  const rest = field.replace(YEAR_TOKEN, (whole, before: string, year: string, at: number) => {
    const previous = field.slice(0, at).trim().split(/\s+/).pop()?.toLowerCase() ?? '';
    if (COMPARING.has(previous)) return whole;
    if (!years.includes(Number(year))) years.push(Number(year));
    return before;
  });
  return { field: years.length === 0 ? field : rest.replace(/\s+/g, ' ').trim(), years };
};
// One year typed is the year asked; two or more name no single year.
export const splitYear = (field: string): { field: string; year: number | undefined } => {
  const { field: rest, years } = splitYears(field);
  return { field: rest, year: years.length === 1 ? years[0] : undefined };
};

// #1256 re-review of #1260: the year asked, from the words and the year passed. A year in the words
// wins over a different one passed (the words are the advisor's; the passed year is the chat's
// reading of them), and the answer says so. Two years in the words give both, each labelled.
export type YearAsked = { field: string; year: number | undefined; years: number[]; yearNote?: string };
export const yearAsked = (asked: string, passed: number | undefined): YearAsked => {
  const { field, years } = splitYears(asked);
  if (years.length > 1) {
    return { field, year: undefined, years, yearNote: `The words name more than one year (${years.join(', ')}), so values for each of those years are given, each with its own year. Never add one year to another.` };
  }
  if (years.length === 1) {
    const [typed] = years;
    const differs = passed !== undefined && passed !== typed;
    return { field, year: typed, years, ...(differs ? { yearNote: `The words ask for ${typed}, but the year ${passed} was also passed; these are the ${typed} values. Tell the advisor, and ask again for ${passed} if that year was meant.` } : {}) };
  }
  return { field, year: passed, years: passed === undefined ? [] : [passed] };
};

// One spelling for a word and its plural: "contributions" is "contribution".
export const stem = (word: string): string => (word.length > 3 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word);

// The words a question asks for, lower case and stemmed, the filler words left out.
export const askedWords = (asked: string): string[] =>
  asked
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    // .filter((word) => word.length > 1 && !STOP_WORDS.has(word))
    .filter((word) => word.length > 1 && !STOP_WORDS.has(word) && !YEAR_WORD.test(word))
    .map(stem);

// The NOA's three income figures carry no line code in their names (noa-rows.ts INCOME_CODES), so a
// question by line finds the assessed figure beside the filed one.
const NOA_RULE_CODES: Readonly<Record<string, string>> = {
  'noa.total_income': '15000',
  'noa.net_income': '23600',
  'noa.taxable_income': '26000',
};

// The words a stored value answers to: its field name's words, its title's, and the short name an
// advisor says ("RRSP" for registered retirement savings plan).
export const fieldWords = (fieldName: string, title: string): Set<string> => {
  const words = new Set(`${fieldName} ${title}`.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word !== '').map(stem));
  if (words.has('registered') && words.has('retirement') && words.has('saving')) words.add('rrsp');
  // #1256 re-review of #1260: the FHSA's short name, and "homebuyers" said as two words
  if (words.has('first') && words.has('home') && words.has('saving')) words.add('fhsa');
  if (words.has('homebuyer')) { words.add('home'); words.add('buyer'); }
  const code = NOA_RULE_CODES[fieldName.toLowerCase()];
  if (code !== undefined) words.add(code);
  return words;
};

// A word matches a field word that is the same, or one it starts (4 letters or more, never a number).
const hasWord = (words: ReadonlySet<string>, wanted: string): boolean =>
  words.has(wanted) || (wanted.length >= 4 && !/^[0-9]+$/.test(wanted) && [...words].some((word) => word.startsWith(wanted)));

// The RRSP statement on a notice: the deduction limit, the available room and the unused room or
// contributions. Asked for room or a limit, all of them come back together, so the chat can tell
// the advisor which figure is which. Never the FHSA's room, which is another account.
const RRSP_ROOM_FIELD = /^noa\.(row_)?[a-z0-9_]*(rrsp_deduction_limit|available_rrsp_contribution_room|available_contribution_room|unused_rrsp_deduction_room|unused_rrsp_contribution)/;
// export const asksRrspRoom = (words: readonly string[]): boolean => {
//   if (words.includes('fhsa') || words.includes('tfsa')) return false;
//   if (words.includes('room')) return true;
//   return words.includes('limit') && (words.includes('rrsp') || words.includes('deduction') || words.includes('contribution'));
// };
// #1256 follow-up (review P2-2): the first home savings account (FHSA) and the tax-free savings
// account (TFSA) by any of their names. "Participation room" is only the FHSA's.
// export const asksFhsa = (words: readonly string[]): boolean =>
//   words.includes('fhsa') || words.includes('participation') || (words.includes('first') && words.includes('home'));
// #1256 re-review of #1260: "first-time home buyers" is not the FHSA; "first home savings" is.
export const asksFhsa = (words: readonly string[]): boolean =>
  words.includes('fhsa') || words.includes('participation') || (words.includes('first') && words.includes('home') && words.includes('saving'));
// A five-digit line code names one line, whatever account it belongs to.
export const asksLineCode = (words: readonly string[]): boolean => words.some((word) => /^[0-9]{5}$/.test(word));
export const asksTfsa = (words: readonly string[]): boolean =>
  words.includes('tfsa') || (words.includes('tax') && words.includes('free'));
export const asksRrspRoom = (words: readonly string[]): boolean => {
  if (asksFhsa(words) || asksTfsa(words)) return false;
  if (words.includes('room')) return true;
  return words.includes('limit') && (words.includes('rrsp') || words.includes('deduction') || words.includes('contribution'));
};
export const isRrspRoomField = (fieldName: string): boolean => RRSP_ROOM_FIELD.test(fieldName.toLowerCase());
const FHSA_FIELD = /fhsa|first_home_saving/;
export const isFhsaField = (fieldName: string): boolean => FHSA_FIELD.test(fieldName.toLowerCase());
// #1256 re-review of #1260: the words that name the FHSA itself, and the ones that ask for its room
const FHSA_NAME_WORDS: ReadonlySet<string> = new Set(['fhsa', 'first', 'home', 'saving', 'account']);
const FHSA_ROOM_WORDS: ReadonlySet<string> = new Set(['room', 'limit', 'participation']);
const FHSA_ROOM_FIELD = /participation_room/;
const matchesFhsaWords = (fieldName: string, title: string, wanted: readonly string[]): boolean => {
  if (!isFhsaField(fieldName)) return false;
  const rest = wanted.filter((word) => !FHSA_NAME_WORDS.has(word));
  if (rest.some((word) => FHSA_ROOM_WORDS.has(word)) && !FHSA_ROOM_FIELD.test(fieldName.toLowerCase())) return false;
  const words = fieldWords(fieldName, title);
  return rest.filter((word) => !FHSA_ROOM_WORDS.has(word)).every((word) => hasWord(words, word));
};

// Every asked word is on the field, in any order; or the question asks for RRSP room and this is one
// of the notice's RRSP statement rows.
// export const matchesWords = (fieldName: string, title: string, asked: string): boolean => {
//   const wanted = askedWords(asked);
//   if (wanted.length === 0) return false;
//   if (asksRrspRoom(wanted) && isRrspRoomField(fieldName)) return true;
//   const words = fieldWords(fieldName, title);
//   return wanted.every((word) => hasWord(words, word));
// };
// #1256 follow-up (review P2-2): an FHSA question finds the FHSA's rows and nothing else; any other
// question never finds an FHSA row by a shared word such as "room".
// export const matchesWords = (fieldName: string, title: string, asked: string): boolean => {
//   const wanted = askedWords(asked);
//   if (wanted.length === 0) return false;
//   if (asksFhsa(wanted)) return isFhsaField(fieldName);
//   if (isFhsaField(fieldName)) return false;
//   if (asksRrspRoom(wanted) && isRrspRoomField(fieldName)) return true;
//   const words = fieldWords(fieldName, title);
//   return wanted.every((word) => hasWord(words, word));
// };
// #1256 re-review of #1260: a line code finds its line, FHSA or not; an FHSA question still needs
// its other words to match ("FHSA deduction" is the deduction only).
export const matchesWords = (fieldName: string, title: string, asked: string): boolean => {
  const wanted = askedWords(asked);
  if (wanted.length === 0) return false;
  if (!asksLineCode(wanted)) {
    if (asksFhsa(wanted)) return matchesFhsaWords(fieldName, title, wanted);
    if (isFhsaField(fieldName)) return false;
  }
  if (asksRrspRoom(wanted) && isRrspRoomField(fieldName)) return true;
  const words = fieldWords(fieldName, title);
  return wanted.every((word) => hasWord(words, word));
};

// The portfolio reads matching facts with one filter. It is wider than the match above (the match
// runs again on what comes back), so a value is never left out by the read alone.
const likeEscape = (text: string) => text.replace(/[\\%_]/g, '\\$&');
type IlikeFilter = { fieldName: { ilike: string } };
export type FieldFilter = IlikeFilter | { or: FieldFilter[] } | { and: FieldFilter[] };
const ilike = (pattern: string): IlikeFilter => ({ fieldName: { ilike: pattern } });
const WORD_SPELLINGS: Readonly<Record<string, readonly string[]>> = {
  rrsp: ['rrsp', 'registered_retirement_savings'],
};
const CODE_FIELDS: Readonly<Record<string, string>> = Object.fromEntries(Object.entries(NOA_RULE_CODES).map(([field, code]) => [code, field]));
export const fieldFilter = (field: string): FieldFilter => {
  const code = /\b\d{5}\b/.exec(field)?.[0];
  if (code !== undefined) {
    const assessed = CODE_FIELDS[code];
    return assessed === undefined ? ilike(`%${code}%`) : { or: [ilike(`%${code}%`), ilike(likeEscape(assessed))] };
  }
  const wanted = askedWords(field);
  const eachWord: FieldFilter = {
    and: wanted.map((word) => {
      const spellings = (WORD_SPELLINGS[word] ?? [word]).map((spelling) => ilike(`%${likeEscape(spelling)}%`));
      return spellings.length === 1 ? spellings[0] : { or: spellings };
    }),
  };
  const words = wanted.length === 0 ? ilike(`%${likeEscape(field.trim().toLowerCase())}%`) : eachWord;
  // return asksRrspRoom(wanted)
  //   ? { or: [words, ilike('noa.%rrsp_deduction_limit%'), ilike('noa.%contribution_room%'), ilike('noa.%unused_rrsp%')] }
  //   : words;
  if (asksFhsa(wanted)) return { or: [words, ilike('%fhsa%'), ilike('%first_home_saving%')] };
  return asksRrspRoom(wanted)
    ? { or: [words, ilike('noa.%rrsp_deduction_limit%'), ilike('noa.%contribution_room%'), ilike('noa.%unused_rrsp%')] }
    : words;
};
