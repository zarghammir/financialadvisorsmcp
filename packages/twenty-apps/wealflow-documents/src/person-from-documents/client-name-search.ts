// No imports: the "Who is this for?" box bundles this file into the browser.
// The filters the box searches clients with, kept apart from React so each has a test.

type NamePart = { name: { firstName: { ilike: string } } } | { name: { lastName: { ilike: string } } };
export type NameSearchFilter = { and: { or: NamePart[] }[] };

const escapeLike = (text: string): string => text.replace(/[\\%_]/g, '\\$&');

const MAX_WORDS = 4;

export const searchWords = (typed: string): string[] => typed.trim().split(/\s+/).filter((word) => word !== '').slice(0, MAX_WORDS);

// Every typed word must be in the first or the last name, so "maya lind" finds Maya Lindqvist.
export const nameSearchFilter = (typed: string): NameSearchFilter | undefined => {
  const words = searchWords(typed);
  if (words.length === 0) return undefined;
  return {
    and: words.map((word) => {
      const like = `%${escapeLike(word)}%`;
      return { or: [{ name: { firstName: { ilike: like } } }, { name: { lastName: { ilike: like } } }] };
    }),
  };
};

type Listed = { id: string };

export const LAST_NAME_HINTS = 6;

// Ask for enough that the already-suggested clients cannot crowd the hints out, plus one to know more exist.
export const lastNameHintsToFetch = (suggested: number): number => LAST_NAME_HINTS + suggested + 1;

// Suggested clients leave before the cut, so a common last name still shows a full list.
export const lastNameHints = <TPerson extends Listed>(found: readonly TPerson[], suggestedIds: readonly string[]): { shown: TPerson[]; more: boolean } => {
  const others = found.filter((person) => !suggestedIds.includes(person.id));
  return { shown: others.slice(0, LAST_NAME_HINTS), more: others.length > LAST_NAME_HINTS };
};

// A client already listed above keeps its one row and one pair of buttons.
export const notListedAbove = <TPerson extends Listed>(found: readonly TPerson[], listedIds: readonly string[]): TPerson[] =>
  found.filter((person) => !listedIds.includes(person.id));

// The whole last name, any capitals: "Lind" is not "Lindqvist". Too short a name says too little.
export const sameLastNameFilter = (lastName: string): { name: { lastName: { ilike: string } } } | undefined => {
  const whole = lastName.trim();
  return whole.length < 2 ? undefined : { name: { lastName: { ilike: escapeLike(whole) } } };
};
