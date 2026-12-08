import { type CheckedFact } from './check-facts.ts';
import { COMPARATIVE, T1_FIELD_PREFIX, type T1RowFacts } from './t1-rows.ts';

// #650 PR 3: a T1's lines read by the AI and by the rules, compared by line code (N1: the two
// name a line from different words). A code's reading is the set of its amounts, so a line printed
// twice counts once (N2: the rules keep both copies, the AI drops one). README, "Reading values".

// the rules' copy of a line, its name marked so Review reads "… read by the rules"
export const READ_BY_RULES = 'read_by_the_rules';

export const RULES_HOLDS = {
  differs:
    'The rules read this line differently from the AI. Check which is right on the page.',
  onlyRules:
    'The rules read this line and the AI didn’t. Check it on the page.',
} as const;

// counts of line codes, never a value, word, code or name. rulesEarlierYear: codes the rules read in
// a comparison page's other column (main's comparative); those amounts are never compared or stored
// here. rulesSinShown: rows, since a row dropped for a SIN keeps no code.
export type T1LineCounts = {
  agreed: number;
  disagreed: number;
  onlyRules: number;
  onlyAi: number;
  aiHeld: number;
  rulesHeld: number;
  rulesEarlierYear: number;
  rulesSinShown: number;
};

// const AI_LINE = new RegExp(`^${T1_FIELD_PREFIX}\\.line_([0-9]{3,5})(?=_|$)`);
// #1212 review P1-1: a copy's line named "….on_summary" is still the AI's line, even with no line name
const AI_LINE = new RegExp(`^${T1_FIELD_PREFIX}\\.line_([0-9]{3,5})(?=[_.]|$)`);

// the line code of one of the AI's T1 line facts; none for a header fact (name, tax year, …)
export const aiLineCode = (fieldName: string): string | undefined =>
  AI_LINE.exec(fieldName)?.[1];

type Reading = { amounts: Set<string>; held: boolean };

const add = (
  readings: Map<string, Reading>,
  code: string,
  fact: CheckedFact,
) => {
  const reading = readings.get(code) ?? {
    amounts: new Set<string>(),
    held: false,
  };
  reading.amounts.add(fact.extractedValue);
  reading.held ||= fact.holdReason !== null;
  readings.set(code, reading);
};

const same = (left: ReadonlySet<string>, right: ReadonlySet<string>): boolean =>
  left.size === right.size && [...left].every((amount) => right.has(amount));

// `differing`: the rules' facts on each code where the two differ or only the rules read it,
// renamed and held, to store beside the AI's
export const compareT1Lines = (
  aiFacts: readonly CheckedFact[],
  rules: Pick<T1RowFacts, 'lines' | 'sinShown'>,
): { counts: T1LineCounts; differing: CheckedFact[] } => {
  const ai = new Map<string, Reading>();
  for (const fact of aiFacts) {
    const code = aiLineCode(fact.fieldName);
    if (code !== undefined) add(ai, code, fact);
  }
  const ruled = new Map<string, Reading>();
  const earlier = new Set<string>();
  for (const { code, kind, fact } of rules.lines) {
    if (kind === COMPARATIVE) earlier.add(code);
    else add(ruled, code, fact);
  }
  const counts: T1LineCounts = {
    agreed: 0,
    disagreed: 0,
    onlyRules: 0,
    onlyAi: 0,
    aiHeld: [...ai.values()].filter((reading) => reading.held).length,
    rulesHeld: [...ruled.values()].filter((reading) => reading.held).length,
    rulesEarlierYear: earlier.size,
    rulesSinShown: rules.sinShown,
  };
  const why = new Map<string, keyof typeof RULES_HOLDS>();
  for (const [code, reading] of ruled) {
    const theirs = ai.get(code);
    if (theirs === undefined) {
      counts.onlyRules += 1;
      why.set(code, 'onlyRules');
    } else if (same(reading.amounts, theirs.amounts)) {
      counts.agreed += 1;
    } else {
      counts.disagreed += 1;
      why.set(code, 'differs');
    }
  }
  counts.onlyAi = [...ai.keys()].filter((code) => !ruled.has(code)).length;
  const differing = rules.lines.flatMap(({ code, kind, fact }) => {
    const reason = kind === COMPARATIVE ? undefined : why.get(code);
    if (reason === undefined) return [];
    const holds = [RULES_HOLDS[reason], fact.holdReason].filter(
      (sentence) => sentence !== null,
    );
    return [
      {
        ...fact,
        fieldName: `${fact.fieldName}_${READ_BY_RULES}`,
        holdReason: holds.join(' '),
      },
    ];
  });
  return { counts, differing };
};
