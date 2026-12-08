import BLANK_FILE from './codes/blank-forms.json' with { type: 'json' };

// #865: the numbers CRA prints on its blank T1 forms (rate tables,
// "maximum" limits, in-line constants), by form and edition. Built by scripts/build-blank-forms.ts.

// a label's words as the form prints them, accents and marks dropped; short words say too little
export const blankWords = (text: string): string[] =>
  text
    .split(/\s+/)
    .map((word) => word.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}]/gu, ''))
    .filter((word) => word.length >= 3);

// an amount in cents: dollars and a cents box ("63,234" "56"), or a decimal mark and one or two digits
export const amountCents = (cores: readonly string[]): number | undefined => {
  const last = cores[cores.length - 1] ?? '';
  const box = cores.length > 1 && /^[0-9]{2}$/.test(last);
  const mark = box ? undefined : /[.,|│¦]([0-9]{1,2})$/.exec(last);
  const cents = box ? last : (mark?.[1].padEnd(2, '0') ?? '00');
  const dollarCores = box ? cores.slice(0, -1) : [...cores.slice(0, -1), mark === null || mark === undefined ? last : last.slice(0, mark.index)];
  const dollars = dollarCores.join('').replace(/[^0-9]/g, '');
  if (dollars.length > 12) return undefined;
  return Number(dollars === '' ? '0' : dollars) * 100 + Number(cents);
};

export type BlankForm = {
  amounts: ReadonlySet<number>;
  // each amount's label words, once for every place the form prints it
  labels: ReadonlyMap<number, ReadonlySet<string>[]>;
};

const FORMS = new Map<string, BlankForm>(
  Object.entries<string[][]>(BLANK_FILE.forms).map(([key, entries]) => {
    const labels = new Map<number, Set<string>[]>();
    for (const [printed, words] of entries) {
      const cents = amountCents([printed]);
      if (cents === undefined || words === undefined) continue;
      labels.set(cents, [...(labels.get(cents) ?? []), new Set(words.split(' '))]);
    }
    return [key, { amounts: new Set(labels.keys()), labels }];
  }),
);

// a form number as its footer prints it ("5010-R") and the edition's tax year
export const blankForm = (form: string, year: number): BlankForm | undefined => FORMS.get(`${form} ${year}`);
