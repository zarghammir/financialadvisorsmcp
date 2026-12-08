// No server imports here: a screen or a logic function may bundle this file. Which family ties a read
// T1 suggests for its person (README, "Family ties from a T1"). Names and printed birth dates only:
// a SIN is never read here.
import { foldName } from '../company/company-name.ts';
import { type FamilyTieStatus } from './family-tie-rules.ts';

export const TIE_KINDS = { SPOUSE: 'SPOUSE_OR_PARTNER', DEPENDANT: 'OTHER' } as const;
export type SuggestedKind = (typeof TIE_KINDS)[keyof typeof TIE_KINDS];

// A box is a fraction of its page, as the reader stores it.
export type FactBox = { pageNumber: number; boxX: number; boxY: number; boxWidth: number; boxHeight: number };

export type NameFact = {
  id: string;
  fieldLabel: string | null;
  extractedValue: string | null;
  editedValue: string | null;
  status: string | null;
  box: FactBox | null;
};

// A page's masked words as the reading job stored them; a hidden word is never read.
export type WordsPage = {
  pageNumber: number;
  words: readonly { text: string; line: string; boxX: number; boxY: number; boxWidth: number; boxHeight: number; hidden?: boolean }[];
};

export type PrintedLine = {
  pageNumber: number;
  text: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
  words: readonly { text: string; left: number; right: number }[];
};

export type ReadName = { name: string; kind: SuggestedKind; birthDate: string | null; factIds: string[] };

export type PersonName = { id: string; firstName: string; lastName: string };

export type ExistingTie = {
  id: string;
  status: FamilyTieStatus;
  kind: string;
  name: string | null;
  birthDate?: string | null;
  personId: string | null;
  relativeId: string | null;
  sourceDocumentId: string | null;
  factIds?: readonly string[] | null;
};

export type NewTie = { name: string; kind: SuggestedKind; birthDate: string | null; personId: string; relativeId: string | null; sourceDocumentId: string; factIds: string[] };

// The words a return prints for someone other than its filer, English and French.
const SPOUSE_WORDS = new Set(['spouse', 'spouses', 'partner', 'partners', 'commonlaw', 'conjoint', 'conjointe', 'conjoints', 'epoux', 'epouse', 'partenaire']);
const DEPENDANT_WORDS = new Set(['dependant', 'dependants', 'dependent', 'dependents', 'charge', 'enfant', 'enfants', 'child', 'children']);
// The filer's own words: a label saying them, and naming no one else, is never a relative's.
const FILER_WORDS = new Set(['your', 'you', 'votre', 'vos', 'vous']);
// Words that open a new part of a form: under one of them that names no one, the field is the filer's.
const SECTION_WORDS = new Set(['information', 'identification', 'renseignements', 'details', 'part', 'partie', 'step', 'etape', 'section', 'schedule', 'annexe']);
const FIRST = [['first', 'name'], ['given', 'name'], ['prenom']];
const LAST = [['last', 'name'], ['surname'], ['family', 'name'], ['nom', 'de', 'famille']];
const NAME = [['name'], ['nom']];
const BIRTH = [['birth'], ['naissance']];
// "Name of your spouse's employer" names a business, not the spouse.
const NOT_A_PERSON = new Set(['employer', 'employeur', 'business', 'entreprise', 'company', 'bank', 'banque', 'institution', 'payer', 'organization', 'organisation']);
const SIN_WORDS = [['sin'], ['nas'], ['social', 'insurance'], ['assurance', 'sociale']];

const has = (tokens: readonly string[], phrases: readonly (readonly string[])[]): boolean =>
  phrases.some((phrase) => tokens.some((_, at) => phrase.every((word, offset) => tokens[at + offset] === word)));

type Side = 'SPOUSE' | 'DEPENDANT' | 'BOTH' | null;
const sideOf = (tokens: readonly string[]): Side => {
  const spouse = tokens.some((token) => SPOUSE_WORDS.has(token));
  const dependant = tokens.some((token) => DEPENDANT_WORDS.has(token));
  return spouse && dependant ? 'BOTH' : spouse ? 'SPOUSE' : dependant ? 'DEPENDANT' : null;
};

// The page's lines, each its words left to right, from the words' own line ids.
export const printedLines = (pages: readonly WordsPage[]): PrintedLine[] =>
  pages.flatMap((page) => {
    const byLine = new Map<string, WordsPage['words'][number][]>();
    for (const word of page.words) if (word.hidden !== true) byLine.set(word.line, [...(byLine.get(word.line) ?? []), word]);
    return [...byLine.values()].map((words) => {
      const sorted = [...words].sort((a, b) => a.boxX - b.boxX);
      return {
        pageNumber: page.pageNumber,
        text: sorted.map((word) => word.text).join(' '),
        left: Math.min(...sorted.map((word) => word.boxX)),
        top: Math.min(...sorted.map((word) => word.boxY)),
        right: Math.max(...sorted.map((word) => word.boxX + word.boxWidth)),
        bottom: Math.max(...sorted.map((word) => word.boxY + word.boxHeight)),
        words: sorted.map((word) => ({ text: word.text, left: word.boxX, right: word.boxX + word.boxWidth })),
      };
    });
  });

// The nearest heading printed above the field in its column: a line naming the spouse or a
// dependant, or one opening another part of the form. Which line it is, and what it names.
// A line that opens no part of the form speaks for a field only through the words over the field's
// own column: "Taxpayer   Spouse" across two columns names no one over the taxpayer's.
const headingOf = (box: FactBox, lines: readonly PrintedLine[]): { key: string; side: Side } | null => {
  let nearest: PrintedLine | null = null;
  for (const line of lines) {
    if (line.pageNumber !== box.pageNumber || (line.top + line.bottom) / 2 >= box.boxY) continue;
    if (line.left >= box.boxX + box.boxWidth || line.right <= box.boxX) continue;
    const tokens = foldName(line.text);
    if (sideOf(tokens) === null && !tokens.some((token) => SECTION_WORDS.has(token))) continue;
    if (nearest === null || line.bottom > nearest.bottom) nearest = line;
  }
  if (nearest === null) return null;
  const tokens = foldName(nearest.text);
  const whole = sideOf(tokens);
  const right = box.boxX + box.boxWidth;
  const column = sideOf(foldName(nearest.words.filter((word) => word.left < right && word.right > box.boxX).map((word) => word.text).join(' ')));
  const opensPart = tokens.some((token) => SECTION_WORDS.has(token)) && !headingsSideBySide(nearest.words);
  return { key: `${nearest.pageNumber}:${nearest.top}:${nearest.left}`, side: whole === 'BOTH' || column === whole || opensPart ? whole : null };
};

// "Client information      Spouse information": two headings a wide gap apart on one line, each
// opening or naming a part, so each speaks only over its own column.
const HEADING_GAP_CHARACTERS = 3;
const headingsSideBySide = (words: PrintedLine['words']): boolean => {
  const characterOf = (word: PrintedLine['words'][number]) => (word.right - word.left) / Math.max([...word.text].length, 1);
  const runs: (typeof words)[number][][] = [];
  for (const word of words) {
    const last = runs[runs.length - 1];
    const before = last?.[last.length - 1];
    if (before !== undefined && word.left - before.right <= HEADING_GAP_CHARACTERS * Math.max(characterOf(before), characterOf(word))) last.push(word);
    else runs.push([word]);
  }
  const headings = runs.filter((run) => {
    const runTokens = foldName(run.map((word) => word.text).join(' '));
    return sideOf(runTokens) !== null || runTokens.some((token) => SECTION_WORDS.has(token));
  });
  return headings.length >= 2;
};

const valueOf = (fact: NameFact): string | null => {
  if (fact.status === 'REJECTED') return null;
  return ((fact.status === 'EDITED' ? (fact.editedValue ?? fact.extractedValue) : fact.extractedValue) ?? '').trim() || null;
};

// a name has no digit, so a number read beside a name label is never taken, a SIN least of all
const nameValue = (value: string): string | null => (/\d/.test(value) || foldName(value).length === 0 ? null : value);

const MAX_AGE_YEARS = 130;
// Year first only ("2015-03-12", "20150312"): "03/12/2015" could be either day or month.
export const birthDateOf = (value: string, today: Date): string | null => {
  const match = /^(\d{4})[-/. ]?(\d{2})[-/. ]?(\d{2})$/.exec(value.trim());
  if (match === null) return null;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  if (date.getTime() > today.getTime() || year < today.getUTCFullYear() - MAX_AGE_YEARS) return null;
  return date.toISOString().slice(0, 10);
};

type Part = 'first' | 'last' | 'whole' | 'birth';
const partOf = (tokens: readonly string[]): Part | null =>
  has(tokens, BIRTH) ? 'birth' : has(tokens, FIRST) ? 'first' : has(tokens, LAST) ? 'last' : has(tokens, NAME) ? 'whole' : null;

const keyOf = (name: string): string => foldName(name).join(' ');

type Found = { fact: NameFact; part: Part; value: string; group: string };

// Whose field it is: the label's words when they name someone, else the heading above it.
const sideOfFact = (tokens: readonly string[], fact: NameFact, lines: readonly PrintedLine[]): { side: Side; group: string } => {
  const named = sideOf(tokens);
  if (named !== null) return { side: named, group: 'label' };
  if (tokens.some((token) => FILER_WORDS.has(token)) || fact.box === null) return { side: null, group: '' };
  const heading = headingOf(fact.box, lines);
  return heading === null ? { side: null, group: '' } : { side: heading.side, group: heading.key };
};

const sameRow = (one: NameFact, other: NameFact): boolean => {
  if (one.box === null || other.box === null || one.box.pageNumber !== other.box.pageNumber) return false;
  const centre = (box: FactBox) => box.boxY + box.boxHeight / 2;
  return Math.abs(centre(one.box) - centre(other.box)) < Math.max(one.box.boxHeight, other.box.boxHeight) * 0.75;
};

const distinct = (found: readonly Found[]): string[] => [...new Set(found.map((one) => one.value))];

const fieldsOf = (facts: readonly NameFact[], lines: readonly PrintedLine[], today: Date): (Found & { side: Side })[] =>
  facts.flatMap((fact) => {
    const tokens = foldName(fact.fieldLabel ?? '');
    const part = partOf(tokens);
    const raw = valueOf(fact);
    if (part === null || raw === null || has(tokens, SIN_WORDS) || tokens.some((token) => NOT_A_PERSON.has(token))) return [];
    const value = part === 'birth' ? birthDateOf(raw, today) : nameValue(raw);
    if (value === null) return [];
    return [{ fact, part, value, ...sideOfFact(tokens, fact, lines) }];
  });

// The spouse's name and each dependant's, with a birth date when the T1 prints one beside it. Two
// different spouse names, or a heading naming both, suggest nothing: that is the advisor's call.
export const namesFromT1 = (facts: readonly NameFact[], lines: readonly PrintedLine[], today: Date): ReadName[] => {
  const fields = fieldsOf(facts, lines, today);
  return [...spouseFrom(fields.filter((one) => one.side === 'SPOUSE')), ...dependantsFrom(fields.filter((one) => one.side === 'DEPENDANT'))];
};

export type FilerName = { firstName: string; lastName: string };

// The filer's name as this T1 prints it: each name field naming no one else. A whole name is carried
// as a last name with no first name, so it is compared part by part.
export const filerNamesFromT1 = (facts: readonly NameFact[], lines: readonly PrintedLine[], today: Date): FilerName[] => {
  const own = fieldsOf(facts, lines, today).filter((one) => one.side === null);
  const of = (part: Part) => distinct(own.filter((one) => one.part === part));
  const lasts = of('last');
  return [
    ...of('first').flatMap((firstName) => (lasts.length === 0 ? [''] : lasts).map((lastName) => ({ firstName, lastName }))),
    ...of('whole').map((lastName) => ({ firstName: '', lastName })),
  ];
};

const spouseFrom = (found: readonly Found[]): ReadName[] => {
  const of = (part: Part) => found.filter((one) => one.part === part);
  const [first, last, whole, birth] = [distinct(of('first')), distinct(of('last')), distinct(of('whole')), distinct(of('birth'))];
  if (first.length > 1 || last.length > 1 || whole.length > 1) return [];
  const name = first.length === 1 ? [first[0], last[0] ?? ''].join(' ').trim() : (whole[0] ?? null);
  if (name === null) return [];
  const used = first.length === 1 ? [...of('first'), ...of('last')] : of('whole');
  return [{ name, kind: TIE_KINDS.SPOUSE, birthDate: birth.length === 1 ? birth[0] : null, factIds: [...used, ...of('birth')].map((one) => one.fact.id) }];
};

// Under one heading, a dependant's last name and birth date are the ones on its row, or the only
// ones when the heading holds one dependant.
const dependantsFrom = (found: readonly Found[]): ReadName[] => {
  const byName = new Map<string, ReadName>();
  for (const group of new Set(found.map((one) => one.group))) {
    const inGroup = found.filter((one) => one.group === group);
    const names = inGroup.filter((one) => one.part === 'first' || one.part === 'whole');
    const beside = (name: Found, part: Part): Found[] => {
      const all = inGroup.filter((one) => one.part === part);
      const row = all.filter((one) => sameRow(one.fact, name.fact));
      return row.length > 0 ? row : names.length === 1 ? all : [];
    };
    for (const name of names) {
      const [last, birth] = [beside(name, 'last'), beside(name, 'birth')];
      const lastName = name.part === 'first' && distinct(last).length === 1 ? last[0].value : '';
      const full = [name.value, lastName].join(' ').trim();
      const known = byName.get(keyOf(full));
      const birthDate = distinct(birth).length === 1 ? birth[0].value : null;
      const ids = [name, ...(lastName === '' ? [] : last), ...(birthDate === null ? [] : birth)].map((one) => one.fact.id);
      byName.set(keyOf(full), {
        name: known?.name ?? full,
        kind: TIE_KINDS.DEPENDANT,
        birthDate: known === undefined ? birthDate : known.birthDate === birthDate ? birthDate : (known.birthDate ?? birthDate),
        factIds: [...(known?.factIds ?? []), ...ids],
      });
    }
  }
  return [...byName.values()];
};

// The pages whose headings decide a field: a field whose label names no one and is not the filer's.
export const pagesToRead = (facts: readonly NameFact[]): number[] => [
  ...new Set(
    facts.flatMap((fact) => {
      const tokens = foldName(fact.fieldLabel ?? '');
      return fact.box === null || partOf(tokens) === null || sideOf(tokens) !== null || tokens.some((token) => FILER_WORDS.has(token)) ? [] : [fact.box.pageNumber];
    }),
  ),
];

// A person is linked only when exactly one other person has the same folded name.
export const onePersonNamed = (name: string, people: readonly PersonName[], exceptId: string): string | null => {
  const key = keyOf(name);
  const found = people.filter((person) => person.id !== exceptId && keyOf(`${person.firstName} ${person.lastName}`) === key);
  return found.length === 1 ? found[0].id : null;
};

// A re-read that misreads one letter: at most one letter added, dropped or changed.
const oneEditApart = (one: string, other: string): boolean => {
  if (Math.abs(one.length - other.length) > 1) return false;
  let start = 0;
  while (start < one.length && one[start] === other[start]) start++;
  let [endOne, endOther] = [one.length, other.length];
  while (endOne > start && endOther > start && one[endOne - 1] === other[endOther - 1]) [endOne, endOther] = [endOne - 1, endOther - 1];
  return endOne - start <= 1 && endOther - start <= 1;
};

// a name's parts, a hyphenated one's each counted, one-letter initials left out
const nameParts = (text: string): string[] => foldName(text.replace(/[‐‑–-]/g, ' ')).filter((part) => part.length > 1);

// A read name is the filer's when it holds their first name and either shares a part of their last
// name or holds no other part, in any order. A whole name tries its first word and its last word as
// the first name ("Maya Lindqvist", "Lindqvist-Berg, Maya").
const spellsFiler = (read: readonly string[], filer: FilerName): boolean => {
  const fits = (first: readonly string[], last: readonly string[]) =>
    first.some((part) => read.includes(part)) && (read.every((part) => first.includes(part)) || read.some((part) => !first.includes(part) && last.includes(part)));
  const first = nameParts(filer.firstName);
  if (first.length > 0) return fits(first, nameParts(filer.lastName));
  const words = `${filer.firstName} ${filer.lastName}`.split(/[\s,]+/).filter((word) => nameParts(word).length > 0);
  return [0, words.length - 1].some((at) => at >= 0 && fits(nameParts(words[at]), nameParts(words.filter((_, other) => other !== at).join(' '))));
};

// New suggestions only. A document suggests each dependant once and one spouse at most, whatever
// became of it, and none beside a tie that already joins the two people. Not right stays answered
// for a re-read of the same fields, or of a name one letter away. A name that could be the filer's,
// by their client record or by the name this T1 prints for them, is never suggested; with no name of
// theirs to compare, nothing is.
export const suggestTies = (input: {
  documentId: string;
  holderId: string;
  names: readonly ReadName[];
  people: readonly PersonName[];
  ties: readonly ExistingTie[];
  filerNames?: readonly FilerName[];
}): NewTie[] => {
  const holder = input.people.find((person) => person.id === input.holderId);
  if (holder === undefined) return [];
  const filers = [holder, ...(input.filerNames ?? [])].filter((filer) => nameParts(`${filer.firstName} ${filer.lastName}`).length > 0);
  if (!filers.some((filer) => filer === holder)) return [];
  // a name of initials only can't be compared, so it is never suggested
  const isFiler = (name: string) => nameParts(name).length === 0 || filers.some((filer) => spellsFiler(nameParts(name), filer));
  const fromDocument = input.ties.filter((tie) => tie.sourceDocumentId === input.documentId);
  const made = (read: ReadName) =>
    fromDocument.some((tie) => {
      if (tie.kind !== read.kind) return false;
      const [was, now] = [keyOf(tie.name ?? ''), keyOf(read.name)];
      return (
        read.kind === TIE_KINDS.SPOUSE ||
        was === now ||
        (tie.factIds ?? []).some((id) => read.factIds.includes(id)) ||
        (tie.status === 'UNDONE' && was !== '' && oneEditApart(was, now))
      );
    });
  const joined = (relativeId: string) =>
    input.ties.some(
      (tie) =>
        tie.status !== 'UNDONE' &&
        ((tie.personId === input.holderId && tie.relativeId === relativeId) || (tie.personId === relativeId && tie.relativeId === input.holderId)),
    );
  return input.names.flatMap((read): NewTie[] => {
    if (isFiler(read.name) || made(read)) return [];
    const relativeId = onePersonNamed(read.name, input.people, input.holderId);
    if (relativeId !== null && joined(relativeId)) return [];
    return [{ name: read.name, kind: read.kind, birthDate: read.birthDate, personId: input.holderId, relativeId, sourceDocumentId: input.documentId, factIds: read.factIds }];
  });
};

// A person made from a suggestion carries its name only: the last word as the last name.
export const personNameOf = (name: string): { firstName: string; lastName: string } => {
  const words = name.trim().split(/\s+/);
  return words.length < 2 ? { firstName: words[0] ?? '', lastName: '' } : { firstName: words.slice(0, -1).join(' '), lastName: words[words.length - 1] };
};

const KIND_WORDS: Readonly<Record<string, string>> = { SPOUSE_OR_PARTNER: 'spouse or partner', OTHER: 'dependant', CHILD: 'child', PARENT: 'parent' };
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const bornWords = (birthDate: string | null | undefined): string => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(birthDate ?? '');
  return match === null ? '' : `, born ${MONTHS[Number(match[2]) - 1]} ${Number(match[3])}, ${match[1]}`;
};
export const suggestionWords = (tie: { name: string | null; kind: string; birthDate?: string | null }, documentName: string | null): { who: string; from: string } => ({
  who: `${tie.name ?? 'A name not read'}, ${KIND_WORDS[tie.kind] ?? 'relative'}${bornWords(tie.birthDate)}`,
  from: `Suggested from ${documentName ?? 'a document'}`,
});
