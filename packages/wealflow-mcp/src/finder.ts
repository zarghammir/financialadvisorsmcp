import type { RawRecord } from './crm.ts';

// #1323: the one client finder every tool uses (find_client, document_status, client_values, the client page,
// Check values, the family tree, Edit). It takes what an advisor types or dictates and finds people and companies:
// - a trailing full stop, commas, brackets and other punctuation are gaps, never part of a name;
// - titles (Mr, Mrs, Ms, Miss, Dr, ...) are dropped when other words are left;
// - accents fold both ways: "Helene" finds "Hélène", "Hélène" finds "Helene";
// - Ltd, Limited, Inc, Corp and the like are dropped, so "Chen Holdings Limited" finds "Chen Holdings Ltd";
// - hyphens and apostrophes split a name, so "Chen-Wong" finds "Chen Wong" and the other way round;
// - word order is free, so "Chen, Wei" finds Wei Chen;
// - a possessive ("Wei Chen's") and an apostrophe at a word's end go first, like a title (#1348 review). Round 5:
//   a name with an 's is always read both ways, with the 's ("Tim Horton's Ltd") and without it (Tim Horton), and
//   the matches go together. One opens only when it is the one whole-name match, and never when the two reads found
//   different clients; a client that may hold the 's in its own name ("Tim Hortons Ltd", "Tim Horton s Ltd") beside
//   another makes it a pick too (#1357: "Tim Horton S Ltd" as well); and (#1357) with no 's typed, so does another
//   match that is the words typed plus an 's ("Wei Kitchen" with Wei's Kitchen Ltd and Wei Kitchen Ltd on file);
// - #1344: the words are read as typed first, notes in brackets included. When nothing matches, a note in brackets
//   ("(Wei's wife)") is dropped; then a place, a year or Jr/Sr at the end ("Wei Chen Burnaby", "Wei Chen 2025",
//   "Amy Chen Jr"). What was dropped is said back (ClientSearch.ignored), never a digit ("a number"); a match found
//   only with a word dropped, or with words past the fifth not read, never opens a client on its own (#1348 review);
// - #1344: a one-letter word is an initial: it matches the start of a name only ("M Chen" is not Amy Chen), and an
//   initial never opens a client on its own. A letter split off by an apostrophe inside a word (the O of O'Brien,
//   the d of d'Arcy) is not an initial.
// Sounds-like spellings ("Way" for Wei) and nicknames ("Ben" for Benjamin) are not matched; the closest names are.
// Nothing matches: the closest names are offered ("Did you mean ..."). Several match: the caller lists them to
// pick from and shows no values, unless exactly one carries the whole name as typed.
//
// The CRM is asked with the request shape it already had: name.firstName / name.lastName / name [ilike] "%word%",
// one and() of words ("w%" and "% w%" for an initial). A word only ever holds letters and digits, so no quote can
// end a filter value; % and _ are the only wildcards, and only this file puts them in (with a space before an initial).

export type ClientKind = 'person' | 'company';
export type Candidate = { kind: ClientKind; record: RawRecord };

// Where the names come from. Each inner list is one word's patterns (ilike, any of them may match the first or the
// last name, or a company's name); every word must match. limit: at most that many records.
export type NameSource = {
  findPeople: (words: readonly (readonly string[])[], limit: number) => Promise<RawRecord[]>;
  findCompanies: (words: readonly (readonly string[])[], limit: number) => Promise<RawRecord[]>;
  // #1366: a person's confirmed family, through the family ties, from that person's side: a spouse or partner, a
  // child, a parent. Left out: relation words ("Wei Chen's wife") are not read.
  relatives?: (personId: string) => Promise<Relative[]>;
};
export type Relation = 'spouse' | 'child' | 'parent';
export type Relative = { relation: Relation; record: RawRecord };

// #1366: a tie as WealFlow stores it (familyTie kind, person, relative), from one person's side.
export const relationOf = (kind: string, personId: string, relativeId: string, from: string): { relation: Relation; id: string } | null => {
  if (personId === relativeId || (from !== personId && from !== relativeId)) return null;
  const other = from === personId ? relativeId : personId;
  if (kind === 'SPOUSE_OR_PARTNER') return { relation: 'spouse', id: other };
  if (kind === 'CHILD') return { relation: from === personId ? 'child' : 'parent', id: other };
  if (kind === 'PARENT') return { relation: from === personId ? 'parent' : 'child', id: other };
  return null;
};

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// What one read takes at most; the caller shows fewer.
export const READ_LIMIT = 50;
export const SHOWN_LIMIT = 10;
// #1366: every close match up to five ("the chens" offers the whole family)
export const SUGGESTION_LIMIT = 5;
const MAX_QUERY_WORDS = 5;

const TITLES: ReadonlySet<string> = new Set(['mr', 'mrs', 'ms', 'miss', 'mx', 'dr', 'prof', 'mme', 'mlle', 'sir', 'madam', 'madame']);
// As the WealFlow app folds a company name (company/company-name.ts, and pages-data/family.ts ORG_SUFFIXES).
export const ORG_SUFFIXES: ReadonlySet<string> = new Set(['inc', 'incorporated', 'ltd', 'limited', 'ltee', 'limitee', 'corp', 'corporation', 'co', 'company', 'llc', 'llp', 'lp', 'plc', 'enr']);

// #1366: the short forms advisors type for a word of a company's name: "Chen Hldgs" is Chen Holdings Ltd. Read both
// ways, in what was typed and in the name on file.
const COMPANY_SHORT: Readonly<Record<string, string>> = {
  hldgs: 'holdings', hldg: 'holdings', hlds: 'holdings', hldngs: 'holdings',
  mgmt: 'management', mgt: 'management', intl: 'international', invts: 'investments', invt: 'investments',
  svcs: 'services', assoc: 'associates', bros: 'brothers', ent: 'enterprises', ents: 'enterprises', grp: 'group',
};
const companyWord = (word: string): string => COMPANY_SHORT[word] ?? word;
const shortFormsOf = (word: string): string[] => Object.entries(COMPANY_SHORT).filter(([, long]) => long === word).map(([short]) => short);

const LETTERS: Readonly<Record<string, string>> = { ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', ł: 'l', đ: 'd', ð: 'd', þ: 'th', ı: 'i' };

// Lower case, accents off, every run of anything but letters and digits one space.
export const foldText = (text: string): string => text
  .normalize('NFKD')
  .replace(/\p{M}/gu, '')
  .toLowerCase()
  .replace(/[ßæœøłđðþı]/g, (letter) => LETTERS[letter] ?? letter)
  .replace(/[^\p{L}\p{N}]+/gu, ' ')
  .trim();

// #1344: a one-letter word is an initial (a letter, not a digit; unless an apostrophe inside a word split it off: ClientQuery.initial).
const isOneLetter = (word: string): boolean => /^\p{L}$/u.test(word);

const tokensOf = (text: string): string[] => foldText(text).split(' ').filter((token) => token !== '');

// initial: the word at that place is an initial (one letter, not split off by an apostrophe inside a word).
// cut (#1348 review): the words past the fifth, which are not read. possessive (round 4): the word is read with its
// 's, as typed: the name must carry the word and the 's ("Horton's"), an apostrophe of any kind.
export type ClientQuery = { typed: string[]; folded: string[]; initial: boolean[]; cut: string[]; possessive: boolean[] };

// #1344: what is dropped from what the advisor typed before the name is read.
const POSSESSIVE = /(\p{L})['’‘`´ʼ＇]s(?![\p{L}\p{N}])/giu;
// round 4: where a possessive was, so the word can be read with its 's first (a private-use letter no one types)
const OWNS = '\uE000';
// a bare apostrophe at the end of a word ("the Chens' file")
const END_APOSTROPHE = /(\p{L})['’‘`´ʼ＇](?![\p{L}\p{N}])/gu;
const BRACKETED = /[([{][^)\]}]*(?:[)\]}]|$)/g;
const SUFFIX_WORDS: ReadonlySet<string> = new Set(['jr', 'sr', 'junior', 'senior', 'ii', 'iii', 'iv']);
// #1348 review: only a year is dropped, at most one, and it is said back as "a number", never its digits
const YEAR = /^(?:19|20)\d\d$/;
const DIGITS = /^\d+$/;
// numbers at the end holding this many digits in all may be a SIN: nothing at the end is dropped or said back
const SIN_DIGITS = 9;
// Provinces, territories and the larger towns, folded; one to three words. No two-letter codes (#1348 review: "On"
// and the like are names too).
const PLACES: ReadonlySet<string> = new Set([
  'canada', 'british columbia', 'alberta', 'saskatchewan', 'manitoba', 'ontario', 'quebec',
  'new brunswick', 'nova scotia', 'pei', 'prince edward island', 'newfoundland', 'labrador',
  'yukon', 'northwest territories', 'nunavut',
  'vancouver', 'north vancouver', 'west vancouver', 'burnaby', 'richmond', 'surrey', 'coquitlam', 'port coquitlam', 'port moody',
  'new westminster', 'delta', 'langley', 'abbotsford', 'chilliwack', 'maple ridge', 'white rock', 'squamish', 'whistler', 'victoria',
  'nanaimo', 'kelowna', 'kamloops', 'vernon', 'penticton', 'prince george', 'calgary', 'edmonton', 'red deer', 'lethbridge',
  'saskatoon', 'regina', 'winnipeg', 'toronto', 'mississauga', 'brampton', 'markham', 'vaughan', 'richmond hill', 'oakville',
  'burlington', 'hamilton', 'ottawa', 'london', 'kitchener', 'waterloo', 'guelph', 'windsor', 'barrie', 'oshawa', 'montreal',
  'laval', 'gatineau', 'quebec city', 'sherbrooke', 'halifax', 'moncton', 'fredericton', 'saint john', 'charlottetown',
  'st johns', 'whitehorse', 'yellowknife', 'iqaluit',
]);
const MAX_NOTE = 60;
// #1366: after a comma ("Wei Chen, Burnaby BC") a province's two letters are a place too; never before one.
const PROVINCE_CODES: ReadonlySet<string> = new Set(['bc', 'ab', 'sk', 'mb', 'on', 'qc', 'nb', 'ns', 'pe', 'nl', 'yt', 'nt', 'nu']);

// One word typed. inner: split off by an apostrophe inside a word (the O of O'Brien, the s of Chen's), so a single
// letter of it is not an initial. possessive (round 4): typed with an 's after it ("Horton's"); the 's is not in text.
export type Word = { text: string; inner: boolean; possessive?: boolean };

const wordsOf = (value: string): Word[] => value
  .split(/[^\p{L}\p{N}'’‘`´ʼ＇\uE000]+/u)
  .flatMap((chunk) => {
    const pieces = chunk.split(/['’‘`´ʼ＇]+/).filter((piece) => piece.replaceAll(OWNS, '') !== '');
    return pieces.map((piece) => {
      const text = piece.replaceAll(OWNS, '');
      return piece.endsWith(OWNS) ? { text, inner: pieces.length > 1, possessive: true } : { text, inner: pieces.length > 1 };
    });
  });

// What was typed, read three ways (#1344, #1348 review):
// - typed: every word as typed, the words in brackets too (a possessive's 's is not a word: the word before it is
//   marked possessive, round 4);
// - words: with notes in brackets gone (ignored says them back);
// - trailing: how many words at the end of words may go too (a place while two words are left before it, one year,
//   Jr/Sr), said back as trailingSaid; suffix: Jr/Sr is among what may go, in a note or at the end.
export type AskedWords = { typed: Word[]; words: Word[]; ignored: string[]; trailing: number; trailingSaid: string[]; suffix: boolean };

export const askedWords = (asked: string): AskedWords => {
  const ignored: string[] = [];
  const original = asked.normalize('NFC');
  // #1348 review: a possessive 's or an apostrophe at a word's end goes before any read, like a title; it is not a
  // word left out ("Wei Chen's" is Wei Chen). Round 4: the word before a possessive 's is marked, to be read with its
  // 's first (readSteps)
  const text = original.replace(POSSESSIVE, `$1${OWNS}`).replace(END_APOSTROPHE, '$1');
  let suffix = false;
  // a note in brackets goes, unless it is all there is; said back as typed when short and free of digits
  const notes: string[] = [];
  const said: string[] = [];
  original.replace(BRACKETED, (note) => { said.push(note.trim()); return ' '; });
  let unbracketed = text.replace(BRACKETED, (note) => { notes.push(note.trim()); return ' '; });
  if (wordsOf(unbracketed).length === 0) unbracketed = text;
  else {
    for (const [index, note] of notes.entries()) {
      const asTyped = said[index] ?? note;
      ignored.push(asTyped.length <= MAX_NOTE && !/\d/.test(asTyped) ? asTyped : 'a note in brackets');
      suffix ||= wordsOf(note).some((word) => SUFFIX_WORDS.has(foldText(word.text)));
    }
  }
  const words = wordsOf(unbracketed);
  // #1366: the words after the last comma, where a province's two letters count as a place
  const comma = unbracketed.lastIndexOf(',');
  const afterComma = comma === -1 ? 0 : wordsOf(unbracketed.slice(comma + 1)).length;
  const trailingSaid: string[] = [];
  let year = false;
  let end = words.length;
  while (end > 1) {
    const last = foldText(words[end - 1].text);
    if (SUFFIX_WORDS.has(last)) {
      suffix = true;
      trailingSaid.unshift(words[end - 1].text);
      end -= 1;
      continue;
    }
    if (YEAR.test(last) && !year) {
      year = true;
      trailingSaid.unshift('a number');
      end -= 1;
      continue;
    }
    const place = [3, 2, 1].find((size) => {
      if (end - size < 2) return false;
      const said = words.slice(end - size, end).map((word) => foldText(word.text)).join(' ');
      return PLACES.has(said) || (size === 1 && end - 1 >= words.length - afterComma && PROVINCE_CODES.has(said));
    });
    if (place === undefined) break;
    trailingSaid.unshift(words.slice(end - place, end).map((word) => word.text).join(' '));
    end -= place;
  }
  // the numbers at the end, all of them: nine digits or more may be a SIN, so nothing at the end goes or is said
  let numbers = 0;
  for (let index = words.length - 1; index >= 0 && DIGITS.test(words[index].text); index -= 1) numbers += words[index].text.length;
  const trailing = numbers >= SIN_DIGITS ? 0 : words.length - end;
  return {
    typed: wordsOf(text),
    words,
    ignored,
    trailing,
    trailingSaid: trailing === 0 ? [] : trailingSaid,
    suffix: suffix && (trailing > 0 || notes.length > 0),
  };
};

const queryOf = (words: readonly Word[], kind: ClientKind): ClientQuery => {
  const keep = (drop: ReadonlySet<string>, from: readonly Word[]): Word[] => {
    const left = from.filter((word) => !drop.has(foldText(word.text)));
    return left.length > 0 ? left : [...from];
  };
  const named = keep(TITLES, words);
  const all = kind === 'company' ? keep(ORG_SUFFIXES, named) : named;
  const kept = all.slice(0, MAX_QUERY_WORDS);
  const folded = kept.map((word) => foldText(word.text).replace(/ /g, '')).map((word) => (kind === 'company' ? companyWord(word) : word));
  return {
    typed: kept.map((word) => word.text),
    folded,
    initial: kept.map((word, index) => !word.possessive && !word.inner && isOneLetter(folded[index])),
    cut: all.slice(MAX_QUERY_WORDS).map((word) => word.text),
    possessive: kept.map((word) => word.possessive === true),
  };
};

// The words of a name as typed, for people or for companies: punctuation is a gap, a possessive and a note in
// brackets go; titles go when other words are left, and for companies the endings too (Ltd, Limited, Inc ...).
// A person's search keeps them: "Wei Co" is not Wei. Trailing places and years stay here (searchClients drops them).
export const clientQuery = (asked: string, kind: ClientKind): ClientQuery => queryOf(askedWords(asked).words, kind);


// The vowels a stored name may carry with an accent the advisor did not type: each one any single letter.
const vowelsOpen = (word: string): string => word.replace(/[aeiouy]/g, '_');

const unique = (values: readonly string[]): string[] => [...new Set(values)];

// What follows a word in a pattern: its 's, the apostrophe any one letter (round 4; the name is checked in fits).
const ownsOf = (query: ClientQuery, index: number): string => (query.possessive[index] ? '_s' : '');

// As typed and folded: never misses a name spelled as asked.
// An initial: the start of a name, or of a later word in it ("Mary Ann" for "A").
// #1366: a company word with a short form ("holdings", "hldgs") is asked for in each form.
export const strictPatterns = (query: ClientQuery): string[][] =>
  query.typed.map((word, index) => (query.initial[index]
    ? unique([`${word}%`, `% ${word}%`, `${query.folded[index]}%`, `% ${query.folded[index]}%`])
    : unique([`%${word}${ownsOf(query, index)}%`, `%${query.folded[index]}${ownsOf(query, index)}%`, ...shortFormsOf(query.folded[index]).map((short) => `%${short}%`)])));

// The accent read: vowels open. Null when that is the strict read again.
export const accentPatterns = (query: ClientQuery): string[][] | null => {
  const open = query.folded.map((word, index) => (query.initial[index] ? [`${word}%`, `% ${word}%`] : [`%${vowelsOpen(word)}${ownsOf(query, index)}%`]));
  return open.every((patterns, index) => query.initial[index] || patterns[0] === `%${query.folded[index]}${ownsOf(query, index)}%`) ? null : open;
};

// The suggestion read: names holding any word typed (#1344), or starting like it, one letter of its first three
// free (accents folded).
export const nearPatterns = (query: ClientQuery): string[][] | null => {
  const holds = query.folded.filter((word) => word.length >= 2).map((word) => `%${word}%`);
  const starts = query.folded.filter((word) => word.length >= 3).flatMap((word) => {
    const [a, b, c] = [...word];
    return [`${a}${b}%`, `_${b}${c}%`, `${a}_${c}%`];
  });
  return holds.length + starts.length === 0 ? null : [unique([...holds, ...starts])];
};

const textOf = (value: unknown): string => (typeof value === 'string' ? value : '');
const nameRecord = (record: RawRecord): RawRecord => (typeof record.name === 'object' && record.name !== null ? record.name as RawRecord : record);
const personParts = (record: RawRecord): string[] => [textOf(nameRecord(record).firstName), textOf(nameRecord(record).lastName)].map(foldText);
const companyTokens = (record: RawRecord): string[] => {
  const tokens = tokensOf(textOf(record.name)).map(companyWord);
  const left = tokens.filter((token) => !ORG_SUFFIXES.has(token));
  return left.length > 0 ? left : tokens;
};

const nameTokens = (candidate: Candidate): string[] => (candidate.kind === 'person'
  ? personParts(candidate.record).join(' ').split(' ').filter((token) => token !== '')
  : companyTokens(candidate.record));

// Round 4: the name as stored, folded but with its apostrophes kept (each one '), to see an 's as typed. Round 5: the
// word starts a word of the name ("Chen's" is not in "Lichen's").
const foldOwned = (text: string): string => text
  .normalize('NFKD')
  .replace(/\p{M}/gu, '')
  .toLowerCase()
  .replace(/[ßæœøłđðþı]/g, (letter) => LETTERS[letter] ?? letter)
  .replace(/['’‘`´ʼ＇]/g, "'")
  .replace(/[^\p{L}\p{N}']+/gu, ' ');
const ownedTexts = (candidate: Candidate): string[] => (candidate.kind === 'person'
  ? [textOf(nameRecord(candidate.record).firstName), textOf(nameRecord(candidate.record).lastName)].map(foldOwned)
  : [foldOwned(textOf(candidate.record.name))]);
// The name carries the word with an 's straight after it ("horton's" in "Tim Horton's Ltd").
const carriesOwned = (candidate: Candidate, word: string): boolean =>
  ownedTexts(candidate).some((text) => new RegExp(`(?<![\\p{L}\\p{N}])${word}'s(?![\\p{L}\\p{N}])`, 'u').test(text));
// Round 5: the name as stored holds the word with a separate "s" straight after it ("Tim Horton s Ltd"): an 's may
// have lost its apostrophe there. #1357: a capital S counts too, also beside small letters ("Tim Horton S Ltd"): an S
// there may be an initial ("Chen Holdings S Ltd"), but the words do not say which, so it is a pick.
// capital: a capital S counts (only a small one for a name typed with no 's: "Wei S. Chen" is an initial there).
const holdsSplitS = (candidate: Candidate, word: string, capital = true): boolean => {
  const raw = candidate.kind === 'person'
    ? `${textOf(nameRecord(candidate.record).firstName)} ${textOf(nameRecord(candidate.record).lastName)}`
    : textOf(candidate.record.name);
  const tokens = raw.normalize('NFKD').replace(/\p{M}/gu, '').split(/[^\p{L}\p{N}'’‘`´ʼ＇]+/u).filter((token) => token !== '');
  return tokens.some((token, index) => foldText(token).replace(/ /g, '') === word && (tokens[index + 1] === 's' || (capital && tokens[index + 1] === 'S')));
};

// #1357: the name is the words typed plus an 's on one of them, the 's as stored ("Wei's Kitchen Ltd" for "Wei
// Kitchen") or split off with a small s ("Wei s Kitchen Ltd"): the advisor may have left the 's out. A capital S
// there is read as an initial ("Wei S. Chen" for "Wei Chen").
// #1363 known limit (lone capital S): so with no 's typed, a client whose whole name is the words typed opens even
// beside a company whose name is those words and a lone capital S ("Tim Horton" opens the person Tim Horton beside
// "Tim Horton S Ltd"). That is an exact whole-name match, so it is not a wrong open; the S may be the 's the advisor
// left out, but it may as well be an initial, and the words do not say which.
const wholeWithOwnS = (candidate: Candidate, folded: readonly string[]): boolean =>
  isWholeName(candidate, [...folded, 's']) && folded.some((word) => carriesOwned(candidate, word) || holdsSplitS(candidate, word, false));

// Every word is part of the first or the last name (a person), or of the name (a company), accents off. initial: which
// words are initials (by default, every one-letter word). possessive (round 4): which words the name must carry with
// their 's, as typed.
export const fits = (
  candidate: Candidate,
  folded: readonly string[],
  initial: readonly boolean[] = folded.map(isOneLetter),
  possessive: readonly boolean[] = [],
): boolean => {
  if (!folded.every((word, index) => possessive[index] !== true || carriesOwned(candidate, word))) return false;
  if (candidate.kind === 'person') {
    const parts = personParts(candidate.record);
    const whole = parts.join(' ');
    return folded.every((word, index) => (initial[index]
      ? nameTokens(candidate).some((token) => token.startsWith(word))
      : parts.some((part) => part.includes(word)) || whole.replace(/ /g, '').includes(word)));
  }
  const name = companyTokens(candidate.record).join(' ');
  return folded.every((word, index) => (initial[index] ? companyTokens(candidate.record).some((token) => token.startsWith(word)) : name.includes(word)));
};

// The whole name as typed, words in any order, accents, titles and company endings off.
export const isWholeName = (candidate: Candidate, folded: readonly string[]): boolean =>
  [...nameTokens(candidate)].sort().join(' ') === [...folded].sort().join(' ');

// Every word typed is a whole word of the name ("Chen" for Wei Chen), not only part of one ("Wei" for Weiming).
export const isWordForWord = (candidate: Candidate, folded: readonly string[]): boolean => {
  const tokens = new Set(nameTokens(candidate));
  return folded.every((word) => tokens.has(word));
};

// Optimal string alignment: a swap of two letters side by side is one step.
const distance = (left: string, right: string): number => {
  const rows = Array.from({ length: left.length + 1 }, (_, i) => Array.from({ length: right.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= left.length; i += 1) {
    for (let j = 1; j <= right.length; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      rows[i][j] = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && left[i - 1] === right[j - 2] && left[i - 2] === right[j - 1]) rows[i][j] = Math.min(rows[i][j], rows[i - 2][j - 2] + 1);
    }
  }
  return rows[left.length][right.length];
};

// How far a name is from the words typed: misses, the words further than one slip from every name word and its
// start (two for a word of five letters or more; an initial: no name word starts with it), then the slips of the
// others. Null unless every word is near, or (#1344) at least one word is in the name as typed ("Wei" in "Wei
// Zhang" offers Wei Chen; "Mei Lam" does not offer Wei Chen for one near word alone).
export const nearness = (
  candidate: Candidate,
  folded: readonly string[],
  everyWord = false,
  initial: readonly boolean[] = folded.map(isOneLetter),
): { misses: number; slips: number } | null => {
  const tokens = nameTokens(candidate);
  let misses = 0;
  let slips = 0;
  let hits = 0;
  for (const [index, word] of folded.entries()) {
    if (initial[index]) {
      if (tokens.some((token) => token.startsWith(word))) hits += 1;
      else misses += 1;
      continue;
    }
    const best = Math.min(...tokens.map((token) => (token.includes(word) ? 0 : Math.min(distance(word, token), distance(word, token.slice(0, word.length))))));
    if (tokens.some((token) => token.includes(word))) hits += 1;
    if (best > (word.length >= 5 ? 2 : 1)) misses += 1;
    else slips += best;
  }
  return misses === 0 || (!everyWord && hits > 0) ? { misses, slips } : null;
};

const idOf = (candidate: Candidate): string => textOf(candidate.record.id).toLowerCase();

// People first, then companies; each read's order kept; one entry per id.
const merged = (lists: ReadonlyArray<readonly Candidate[]>): Candidate[] => {
  const seen = new Set<string>();
  const out: Candidate[] = [];
  for (const candidate of lists.flat()) {
    const id = idOf(candidate);
    if (!UUID.test(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(candidate);
  }
  return out;
};

// People before companies, each kind's order kept.
const peopleFirst = (candidates: readonly Candidate[]): Candidate[] => [
  ...candidates.filter((candidate) => candidate.kind === 'person'),
  ...candidates.filter((candidate) => candidate.kind === 'company'),
];

const as = (kind: ClientKind) => (records: readonly RawRecord[]): Candidate[] => records.map((record) => ({ kind, record }));

// All reads at once; when some fail, the first failure in this order is the answer (people before companies).
const settle = async <T>(reads: ReadonlyArray<Promise<T>>): Promise<T[]> => {
  const settled = await Promise.allSettled(reads);
  const failed = settled.find((one) => one.status === 'rejected');
  if (failed !== undefined) throw (failed as PromiseRejectedResult).reason;
  return settled.map((one) => (one as PromiseFulfilledResult<T>).value);
};

export type ClientSearch = {
  // every client the words fit, people first
  matches: Candidate[];
  // a read stopped at its limit: there may be more
  more: boolean;
  // nothing matched: the closest names, best first
  suggestions: Candidate[];
  // #1344: what was dropped from what was typed, to say back: a note in brackets, "'s", a place, "a number", Jr
  ignored: string[];
  // #1344, #1348 review: the words were not enough to open one client alone: an initial, or any word dropped
  unsure: boolean;
  // why: an initial was read; a Jr or Sr was dropped (it may name a different person, a son or a father)
  initial: boolean;
  suffix: boolean;
  // the words the matches were read with
  query: Record<ClientKind, ClientQuery>;
  // round 5: a name with an 's: the read that kept it, and the ids it found (their whole name counts the s)
  owned?: { query: Record<ClientKind, ClientQuery>; ids: string[] };
  // #1366: a family surname alone ("the Chens"): the surname as stored, to offer the family page too
  family?: string;
};

type Read = { matches: Candidate[]; more: boolean; query: Record<ClientKind, ClientQuery> };

const foldedOf = (query: Record<ClientKind, ClientQuery>) => (candidate: Candidate): string[] => query[candidate.kind].folded;
const initialOf = (query: Record<ClientKind, ClientQuery>) => (candidate: Candidate): boolean[] => query[candidate.kind].initial;
// The whole name as read (round 4): a word read with its 's has the s as a word of the name too ("Tim Horton's Ltd"
// is tim, horton, s).
const wholeOf = (query: Record<ClientKind, ClientQuery>) => (candidate: Candidate): string[] =>
  [...query[candidate.kind].folded, ...query[candidate.kind].possessive.filter((owned) => owned).map(() => 's')];

const readWords = async (source: NameSource, words: readonly Word[]): Promise<Read> => {
  const query = { person: queryOf(words, 'person'), company: queryOf(words, 'company') };
  const peopleAccent = accentPatterns(query.person);
  const companiesAccent = accentPatterns(query.company);
  const reads = await settle([
    source.findPeople(strictPatterns(query.person), READ_LIMIT).then(as('person')),
    peopleAccent === null ? Promise.resolve([]) : source.findPeople(peopleAccent, READ_LIMIT).then(as('person')),
    source.findCompanies(strictPatterns(query.company), READ_LIMIT).then(as('company')),
    companiesAccent === null ? Promise.resolve([]) : source.findCompanies(companiesAccent, READ_LIMIT).then(as('company')),
  ]);
  const more = reads.some((read) => read.length >= READ_LIMIT);
  return { matches: merged(reads).filter((candidate) => fits(candidate, foldedOf(query)(candidate), initialOf(query)(candidate), query[candidate.kind].possessive)), more, query };
};

const hasInitial = (query: Record<ClientKind, ClientQuery>): boolean => query.person.initial.some((initial) => initial);
const sameWords = (left: readonly Word[], right: readonly Word[]): boolean => left.length === right.length && left.every((word, index) => word.text === right[index].text);

// #1348 review: the reads, in order, each only when the one before found nothing: as typed, the words in brackets
// too; then without the notes in brackets; then without the place, year or Jr/Sr at the end. dropped: said back.
// Round 4: each read with a possessive is made twice, first with the 's as typed (the name must carry it), then
// without it (stripped: the words whose 's was taken off to match).
export type ReadStep = { words: Word[]; dropped: string[]; stripped?: string[] };
export const readSteps = (typed: AskedWords): ReadStep[] => {
  const steps: ReadStep[] = [];
  if (!sameWords(typed.typed, typed.words)) steps.push({ words: typed.typed, dropped: [] });
  steps.push({ words: typed.words, dropped: typed.ignored });
  if (typed.trailing > 0) steps.push({ words: typed.words.slice(0, typed.words.length - typed.trailing), dropped: [...typed.ignored, ...typed.trailingSaid] });
  return steps.flatMap((step) => (step.words.some((word) => word.possessive === true)
    ? [step, {
      ...step,
      words: step.words.map(({ text, inner }) => ({ text, inner })),
      stripped: step.words.filter((word) => word.possessive === true).map((word) => word.text),
    }]
    : [step]));
};
// The query one read asks with (the tests build the CRM's filters from it).
export const wordsQuery = (words: readonly Word[], kind: ClientKind): ClientQuery => queryOf(words, kind);

// #1366: words that name a client's relative ("Wei Chen's wife", "son of Wei Chen"), and the words around them.
const RELATION_WORDS: Readonly<Record<string, Relation>> = {
  wife: 'spouse', husband: 'spouse', spouse: 'spouse', partner: 'spouse', hubby: 'spouse',
  son: 'child', daughter: 'child', child: 'child', kid: 'child', sons: 'child', daughters: 'child', children: 'child', kids: 'child',
  mother: 'parent', father: 'parent', parent: 'parent', mom: 'parent', dad: 'parent', parents: 'parent',
};
const LINK_WORDS: ReadonlySet<string> = new Set(['of', 'the', 'and', 'his', 'her', 'their', 's']);
// "Mr and Mrs Chen": a man's and a woman's title joined by "and" (or &) is a couple.
const HIS_TITLES: ReadonlySet<string> = new Set(['mr', 'sir']);
const HER_TITLES: ReadonlySet<string> = new Set(['mrs', 'ms', 'miss', 'madam', 'madame', 'mme', 'mlle']);

// The people the words name exactly (every word a whole word of the name), people only.
const namedPeople = async (source: NameSource, words: readonly Word[]): Promise<Candidate[]> => {
  if (words.length === 0) return [];
  const read = await readWords(source, words);
  return read.matches.filter((candidate) => candidate.kind === 'person' && isWordForWord(candidate, read.query.person.folded));
};

// Words that name a relative only at the end of the words ("Lin Chen spouse"); the others ("son", "partner") only with
// an 's before them or "of" after them, so a surname like Son or Partner, or "Smith Sons", stays a name (#1368 review).
const END_RELATION_WORDS: ReadonlySet<string> = new Set(['wife', 'husband', 'spouse', 'hubby']);

// The relation the words are shaped as, and the name words it is of: "X's wife", "wife of X", "X wife" (spouse words
// only, at the end). Every other word must be a link word ("the", "his"). null when the words are not so shaped.
const relationShape = (words: readonly Word[], folded: readonly string[]): { relation: Relation; name: Word[] } | null => {
  const onlyLinks = (from: number, to: number): boolean => folded.slice(from, to).every((word) => LINK_WORDS.has(word));
  for (let at = 0; at < words.length; at += 1) {
    const relation = RELATION_WORDS[folded[at]];
    if (relation === undefined) continue;
    // "wife of Wei Chen", "the son of Wei Chen"
    if (folded[at + 1] === 'of' && onlyLinks(0, at)) {
      const name = words.slice(at + 2).filter((_, index) => !LINK_WORDS.has(folded[at + 2 + index]));
      if (name.length > 0) return { relation, name };
    }
    // "Wei Chen's wife", "Wei Chen's son"
    if (at > 0 && words[at - 1].possessive === true && onlyLinks(at + 1, words.length)) return { relation, name: words.slice(0, at) };
    // "Lin Chen spouse"
    if (at > 0 && at === words.length - 1 && END_RELATION_WORDS.has(folded[at])) return { relation, name: words.slice(0, at) };
  }
  return null;
};

// #1366: the clients relation words point at, through the family ties: "Wei Chen's wife" is Wei Chen's spouse, "son of
// Wei Chen" his children; "Mr and Mrs Chen" the couples (spouses to each other) among the Chens, never a child. null
// when the words are not shaped as a relation, name no one, or the ties give no one (the search goes on as before).
const relationOffers = async (source: NameSource, words: readonly Word[]): Promise<Candidate[] | null> => {
  const relatives = source.relatives;
  if (relatives === undefined) return null;
  const folded = words.map((word) => foldText(word.text));
  // "mr and mrs", "mr & mrs", "mr mrs": both titles
  const couple = folded.some((word) => HIS_TITLES.has(word)) && folded.some((word) => HER_TITLES.has(word));
  const shape = couple ? null : relationShape(words, folded);
  if (!couple && shape === null) return null;
  const rest = (couple ? words.filter((_, index) => !LINK_WORDS.has(folded[index]) && !HIS_TITLES.has(folded[index]) && !HER_TITLES.has(folded[index])) : shape?.name ?? [])
    .map(({ text, inner }) => ({ text, inner }));
  const named = await namedPeople(source, rest);
  if (named.length === 0) return null;
  const ties = await settle(named.map((candidate) => relatives(idOf(candidate))));
  const ids = new Set(named.map(idOf));
  const offers = couple
    // a couple: the people named whose spouse is named too (cut to the limit after this, #1368 review)
    ? named.filter((candidate, index) => ties[index].some((tie) => tie.relation === 'spouse' && ids.has(textOf(tie.record.id).toLowerCase())))
    : ties.flat().filter((tie) => tie.relation === shape?.relation).map((tie): Candidate => ({ kind: 'person', record: tie.record }));
  const offered = merged([offers]).slice(0, SUGGESTION_LIMIT);
  return offered.length === 0 ? null : offered;
};

// #1366: a word typed that a name word starts ("Benjamin" for Ben): ranks that name first among equally close ones.
const startsCount = (candidate: Candidate, folded: readonly string[]): number =>
  folded.filter((word) => nameTokens(candidate).some((token) => token.length >= 3 && token !== word && word.startsWith(token))).length;

// #1366: a family surname alone ("Chen", "the Chens"): the surname as stored when two or more people offered carry it.
const familyOf = (words: readonly Word[], offered: readonly Candidate[]): string | undefined => {
  const left = words.map((word) => foldText(word.text)).filter((word) => word !== 'the' && word !== 'family');
  if (left.length !== 1) return undefined;
  const asked = left[0];
  const forms = new Set([asked, asked.replace(/es$/, ''), asked.replace(/s$/, '')]);
  const carriers = offered.filter((candidate) => candidate.kind === 'person' && forms.has(foldText(textOf(nameRecord(candidate.record).lastName))));
  return carriers.length >= 2 ? textOf(nameRecord(carriers[0].record).lastName).trim() : undefined;
};

// everyWord: offer only names every word is near (the New client page's "a client with a close name" warning, where
// one shared word, "Lam" in Mei Lam and Lam Design Inc, is not a close name).
export const searchClients = async (source: NameSource, asked: string, options: { everyWord?: boolean } = {}): Promise<ClientSearch> => {
  const typed = askedWords(asked);
  const empty = { person: queryOf([], 'person'), company: queryOf([], 'company') };
  if (typed.words.length === 0) return { matches: [], more: false, suggestions: [], ignored: [], unsure: false, initial: false, suffix: false, query: empty };
  const steps = readSteps(typed);
  let read: Read = { matches: [], more: false, query: empty };
  let step = steps[0];
  let kept: Read | undefined;
  for (let index = 0; index < steps.length; index += 1) {
    step = steps[index];
    const plain = steps[index + 1];
    if (plain?.stripped !== undefined && step.words.some((word) => word.possessive === true)) {
      // round 5: a name with an 's is read both ways at once, the 's kept and taken off; the matches go together,
      // people first, so the person shows beside the company
      const [withOwns, without] = await settle([readWords(source, step.words), readWords(source, plain.words)]);
      kept = withOwns;
      read = { matches: peopleFirst(merged([withOwns.matches, without.matches])), more: withOwns.more || without.more, query: without.query };
      step = plain;
      index += 1;
    } else {
      kept = undefined;
      read = await readWords(source, step.words);
    }
    if (read.matches.length > 0) break;
  }
  const initial = hasInitial(read.query);
  const keptIds = (kept?.matches ?? []).map(idOf);
  // round 5: the read with the 's and the read without it found different clients ("Mario's": Mario's Pizza Ltd and
  // Mario Rossi): the words do not say which
  const ownedBoth = keptIds.length > 0 && read.matches.some((candidate) => !keptIds.includes(idOf(candidate)));
  // round 4: another match holds the word only inside a longer word ("Tim Hortons Ltd" for "Tim Horton's", beside Tim
  // Horton), or (round 5) with a small "s" of its own after it ("Tim Horton s Ltd"): the 's may be part of that name
  const owned = (step.stripped ?? []).map((word) => foldText(word).replace(/ /g, ''));
  const ownedApart = read.matches.length > 1
    && read.matches.some((candidate) => owned.some((word) => !nameTokens(candidate).includes(word) || holdsSplitS(candidate, word)));
  // #1357: no 's typed ("Wei Kitchen"), and another match is the words typed plus an 's ("Wei's Kitchen Ltd" beside Wei
  // Kitchen Ltd): the 's may only have been left out, so the words do not say which
  const sLeftOut = step.stripped === undefined && read.matches.length > 1
    && read.matches.some((candidate) => wholeWithOwnS(candidate, read.query[candidate.kind].folded));
  // #1348 review: the words past the fifth are not read, so a match on the first five is not sure; they are said back
  // (a word with a digit as "a number")
  const cut = [...new Set((['person', 'company'] as const)
    .filter((kind) => read.matches.some((candidate) => candidate.kind === kind))
    .flatMap((kind) => read.query[kind].cut)
    .map((word) => (/\d/.test(word) ? 'a number' : word)))];
  const answer = {
    more: read.more,
    ignored: [...step.dropped, ...cut],
    // a match found only with a word dropped or cut is never sure (#1348 review)
    unsure: initial || step.dropped.length > 0 || cut.length > 0 || ownedApart || ownedBoth || sLeftOut,
    initial,
    suffix: step.dropped.length > 0 && typed.suffix,
    query: read.query,
    ...(kept === undefined ? {} : { owned: { query: kept.query, ids: keptIds } }),
  };
  // #1366: relation words and "mr and mrs": the relatives the family ties give, never a guess, even when the other
  // words alone would read ("mr mrs chen" is the couple, not every Chen)
  // (#1368 review) never when the words already name a client word for word ("Min Son", "Smith Sons Ltd")
  const typedFolded = typed.words.map((word) => foldText(word.text));
  const exact = read.matches.some((candidate) => isWordForWord(candidate, typedFolded));
  const related = exact ? null : await relationOffers(source, typed.words);
  if (related !== null) return { ...answer, unsure: true, matches: [], suggestions: related };
  if (read.matches.length > 0) return { ...answer, matches: read.matches, suggestions: [] };
  const peopleNear = nearPatterns(read.query.person);
  const companiesNear = nearPatterns(read.query.company);
  if (peopleNear === null && companiesNear === null) return { ...answer, matches: [], suggestions: [] };
  const near = await settle([
    peopleNear === null ? Promise.resolve([]) : source.findPeople(peopleNear, READ_LIMIT).then(as('person')),
    companiesNear === null ? Promise.resolve([]) : source.findCompanies(companiesNear, READ_LIMIT).then(as('company')),
  ]);
  const scored = merged(near).flatMap((candidate) => {
    const score = nearness(candidate, foldedOf(read.query)(candidate), options.everyWord === true, initialOf(read.query)(candidate));
    return score === null ? [] : [{ candidate, score, starts: startsCount(candidate, foldedOf(read.query)(candidate)) }];
  });
  // the fewest words missed only, then (#1366) a name word a typed word starts with ("Ben" for "Benjamin"), then the
  // fewest slips
  const fewest = Math.min(...scored.map(({ score }) => score.misses));
  const suggestions = scored
    .filter(({ score }) => score.misses === fewest)
    .sort((left, right) => right.starts - left.starts || left.score.slips - right.score.slips)
    .slice(0, SUGGESTION_LIMIT)
    .map(({ candidate }) => candidate);
  const family = familyOf(typed.words, suggestions);
  return { ...answer, matches: [], suggestions, ...(family === undefined ? {} : { family }) };
};

// The client the words name, or null when the advisor must pick (#1332 review: opening the wrong person is worse
// than one more click):
// - a read stopped at its limit: never, another client of that name may be past it;
// - an initial (#1344), or any word dropped (#1348 review): never, the words do not say which client;
// - one match: only when every word typed is a whole word of its name ("Wei Chen" never opens Weiming Chen alone);
// - several: the one that carries the whole name as typed, when exactly one does.
// - a name with an 's (round 5): the one whole-name match of both reads, with the 's and without it, and never when
//   the two reads found different clients.
export const chosenClient = (search: ClientSearch): Candidate | null => {
  if (search.more || search.unsure || search.matches.length === 0) return null;
  const foldedFor = foldedOf(search.query);
  // round 5: a name with an 's opens only the one whole-name match of both reads (with the 's, its s counts as a
  // word), never one match on part of a name ("Chen's" never opens Chen's Kitchen Ltd)
  const { owned } = search;
  if (owned !== undefined) {
    const whole = search.matches.filter((candidate) => isWholeName(candidate, foldedFor(candidate))
      || (owned.ids.includes(idOf(candidate)) && isWholeName(candidate, wholeOf(owned.query)(candidate))));
    return whole.length === 1 ? whole[0] : null;
  }
  if (search.matches.length === 1) return isWordForWord(search.matches[0], foldedFor(search.matches[0])) ? search.matches[0] : null;
  const whole = search.matches.filter((candidate) => isWholeName(candidate, wholeOf(search.query)(candidate)));
  return whole.length === 1 ? whole[0] : null;
};

// ---- the CRM request shape, and the same rule for records in memory (demo mode, tests)

// and(or(first ilike, last ilike, ...), ...) for people; and(or(name ilike, ...), ...) for companies.
export const peopleFilter = (words: readonly (readonly string[])[]): string =>
  `and(${words.map((patterns) => `or(${patterns.flatMap((pattern) => [`name.firstName[ilike]:"${pattern}"`, `name.lastName[ilike]:"${pattern}"`]).join(',')})`).join(',')})`;
export const companiesFilter = (words: readonly (readonly string[])[]): string =>
  `and(${words.map((patterns) => `or(${patterns.map((pattern) => `name[ilike]:"${pattern}"`).join(',')})`).join(',')})`;

const likeTest = (pattern: string, text: string): boolean => {
  const source = [...pattern].map((character) => (character === '%' ? '.*' : character === '_' ? '.' : character.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('');
  return new RegExp(`^${source}$`, 'isu').test(text);
};

// The same filter on records already in memory (the demo family), as the CRM's ilike would answer it.
export const memoryNameSource = (
  people: () => readonly RawRecord[],
  companies: () => readonly RawRecord[],
  relatives?: NameSource['relatives'],
): NameSource => ({
  ...(relatives === undefined ? {} : { relatives }),
  findPeople: async (words, limit) => people().filter((record) => {
    const name = nameRecord(record);
    return words.every((patterns) => patterns.some((pattern) => likeTest(pattern, textOf(name.firstName)) || likeTest(pattern, textOf(name.lastName))));
  }).slice(0, limit),
  findCompanies: async (words, limit) => companies().filter((record) => words.every((patterns) => patterns.some((pattern) => likeTest(pattern, textOf(record.name))))).slice(0, limit),
});
