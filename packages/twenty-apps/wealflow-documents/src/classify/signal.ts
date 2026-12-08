// One phrase of main's rules classifier (classify/rules.py `Signal`), its guards by main's names.
export type Signal = {
  label: string;
  // folded: lower case, no accents
  phrase: string;
  weight: number;
  // counts only in the title zone (short, ambiguous words like "T4")
  titleOnly: boolean;
  // ignored when the title holds any of these
  unlessTitle: readonly string[];
  // counts only when the title holds one of these
  ifTitle: readonly string[];
  // an occurrence inside one of these longer names is not it
  partOf: readonly string[];
  // counts only where it starts a title line ("Will", not "what will")
  lineStart: boolean;
  // ignored when the pages read hold any of these
  unlessAny: readonly string[];
  // true: only on an illustration; false: never on one; null: either
  illustrated: boolean | null;
};
