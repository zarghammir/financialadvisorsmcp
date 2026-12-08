// #845: the facts a reviewer approved in Review, or the value a reviewer typed for one they
// edited, are the answer key. A change to the reading is scored by replaying it at the PR's base and
// head on the stored words and counting, never printing, how the key's values came out.
import { readMoney } from '../extract/read-values.ts';

export type StoredFact = {
  fieldName: string;
  status: string;
  extractedValue: string | null;
  editedValue: string | null;
  partyIndex?: number | null;
};

export type ProducedFact = {
  fieldName: string;
  extractedValue: string;
  holdReason: string | null;
  partyIndex?: number | null;
};

export type KeyFact = { fieldName: string; partyIndex: number | null; value: string; edited: boolean };

type Reading = { state: 'right' | 'wrong' | 'none'; value: string | null; held: boolean };

export type DocumentScore = {
  keyFacts: number;
  edited: number;
  matched: number;
  gained: number;
  newlyHeld: number;
  noLongerHeld: number;
  lost: number;
  lostToWrong: number;
  lostToNothing: number;
  changed: number;
  stillUnmatched: number;
  added: number;
  gone: number;
  rejectedReadAtBase: number;
  rejectedReadAtHead: number;
  // the key facts lost, by kind: a line's code, a single field's name, or "row"; never a value
  lostKinds: string[];
};

const identity = (fact: { fieldName: string; partyIndex?: number | null }): string => `${fact.fieldName}\u0000${fact.partyIndex ?? ''}`;

// a person's typed "62,000" is the reader's "62000.00"
export const sameValue = (left: string, right: string): boolean => {
  const [one, two] = [left.trim().replace(/\s+/g, ' '), right.trim().replace(/\s+/g, ' ')];
  if (one === two) return true;
  const money = readMoney(one);
  return money !== undefined && money === readMoney(two);
};

export const answerKey = (stored: readonly StoredFact[]): KeyFact[] =>
  stored.flatMap((fact) => {
    const value = fact.status === 'APPROVED' ? fact.extractedValue : fact.status === 'EDITED' ? fact.editedValue : null;
    if (value === null || value.trim() === '') return [];
    return [{ fieldName: fact.fieldName, partyIndex: fact.partyIndex ?? null, value, edited: fact.status === 'EDITED' }];
  });

const withValue = (produced: readonly ProducedFact[]) => produced.filter((fact) => fact.extractedValue.trim() !== '');

// each produced value answers one key fact at most: a value read once can't match two approvals
const readingsOf = (key: readonly KeyFact[], produced: readonly ProducedFact[]): Reading[] => {
  const pools = new Map<string, ProducedFact[]>();
  for (const fact of withValue(produced)) pools.set(identity(fact), [...(pools.get(identity(fact)) ?? []), fact]);
  const readings: (Reading | undefined)[] = key.map((fact) => {
    const pool = pools.get(identity(fact)) ?? [];
    const at = pool.findIndex((one) => sameValue(one.extractedValue, fact.value));
    if (at === -1) return undefined;
    const [match] = pool.splice(at, 1);
    return { state: 'right', value: match.extractedValue, held: match.holdReason !== null };
  });
  return readings.map((reading, index) => {
    if (reading !== undefined) return reading;
    const other = (pools.get(identity(key[index])) ?? []).shift();
    return other === undefined ? { state: 'none', value: null, held: false } : { state: 'wrong', value: other.extractedValue, held: other.holdReason !== null };
  });
};

// values read that answer no key fact, as identity and value
const extras = (key: readonly KeyFact[], produced: readonly ProducedFact[]): string[] => {
  const left = [...key];
  return withValue(produced).flatMap((fact) => {
    const at = left.findIndex((one) => identity(one) === identity(fact) && sameValue(one.value, fact.extractedValue));
    if (at !== -1) {
      left.splice(at, 1);
      return [];
    }
    return [`${identity(fact)}\u0000${fact.extractedValue.trim()}`];
  });
};

const minus = (from: readonly string[], take: readonly string[]): number => {
  const left = [...take];
  return from.filter((one) => {
    const at = left.indexOf(one);
    if (at === -1) return true;
    left.splice(at, 1);
    return false;
  }).length;
};

const rejectedRead = (stored: readonly StoredFact[], produced: readonly ProducedFact[]): number =>
  stored.filter(
    (fact) =>
      fact.status === 'REJECTED' &&
      (fact.extractedValue ?? '').trim() !== '' &&
      produced.some((one) => identity(one) === identity(fact) && one.holdReason === null && sameValue(one.extractedValue, fact.extractedValue ?? '')),
  ).length;

export const keyKind = (fieldName: string, singleFields: ReadonlySet<string>): string => {
  if (singleFields.has(fieldName)) return fieldName;
  const code = /\.line_([0-9]{3,5})/.exec(fieldName);
  return code === null ? 'row' : `line ${code[1]}`;
};

// base and head are one document's facts as the code at the PR's base and head read it. Lost: a key
// value the base read right that the head doesn't. Changed: a wrong value the head reads differently.
export const scoreDocument = (
  stored: readonly StoredFact[],
  base: readonly ProducedFact[],
  head: readonly ProducedFact[],
  singleFields: ReadonlySet<string> = new Set(),
): DocumentScore => {
  const key = answerKey(stored);
  const [atBase, atHead] = [readingsOf(key, base), readingsOf(key, head)];
  const score: DocumentScore = {
    keyFacts: key.length,
    edited: key.filter((fact) => fact.edited).length,
    matched: 0,
    gained: 0,
    newlyHeld: 0,
    noLongerHeld: 0,
    lost: 0,
    lostToWrong: 0,
    lostToNothing: 0,
    changed: 0,
    stillUnmatched: 0,
    added: minus(extras(key, head), extras(key, base)),
    gone: minus(extras(key, base), extras(key, head)),
    rejectedReadAtBase: rejectedRead(stored, base),
    rejectedReadAtHead: rejectedRead(stored, head),
    lostKinds: [],
  };
  for (const [index, now] of atHead.entries()) {
    const before = atBase[index];
    if (now.state === 'right') {
      score.matched += 1;
      if (before.state !== 'right') score.gained += 1;
      else if (now.held && !before.held) score.newlyHeld += 1;
      else if (!now.held && before.held) score.noLongerHeld += 1;
    } else if (before.state === 'right') {
      score.lost += 1;
      if (now.state === 'wrong') score.lostToWrong += 1;
      else score.lostToNothing += 1;
      score.lostKinds.push(keyKind(key[index].fieldName, singleFields));
    } else if (now.state === 'wrong' && (before.value === null || !sameValue(before.value, now.value ?? ''))) {
      score.changed += 1;
    } else {
      score.stillUnmatched += 1;
    }
  }
  return score;
};

// the replay's own floor: how many stored values (any status) the base reproduces
export const reproduced = (stored: readonly StoredFact[], base: readonly ProducedFact[]): { storedValues: number; reproduced: number } => {
  const asKey: StoredFact[] = stored
    .filter((fact) => (fact.extractedValue ?? '').trim() !== '')
    .map((fact) => ({ ...fact, status: 'APPROVED', editedValue: null }));
  const readings = readingsOf(answerKey(asKey), base);
  return { storedValues: asKey.length, reproduced: readings.filter((reading) => reading.state === 'right').length };
};
