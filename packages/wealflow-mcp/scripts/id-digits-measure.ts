// #1395: one measure of "digits of a typed SIN given back" by client_values, so a count can be read as safe or not.
//
// The question: when an advisor types a nine-digit id (a SIN) into the line or year of client_values, which digits of
// the reply can only have come from that id? A plain count of the id's digits anywhere in the reply (the #1383 review's
// third probe) also counts the answer's own line codes, years and amounts, so it mixes data with leaks.
//
// The measure is differential. Each ask is a template with the id's nine digits in it. It is asked three times: with
// the id, and with two other ids made from it by swapping every digit (x -> x+5 mod 10, and x -> 9-x; neither keeps
// any digit). Everything else in the ask is the same. Then, for the reply to the real id:
// - a digit run that is the same in all three replies (aligned token by token, rows matched as whole rows first) is
//   the answer's own: it did not change when only the id changed, so it is not counted;
// - a digit run that changed when the id changed is "tied to the id" (the id decided it). This holds the typed digits
//   said back as typed when they are a real line code or year (the read used them), and rows the id picked;
// - one that changed exactly as the swap changed the id, in both swaps, is "said back for any id" (anyId): typed
//   digits that come back whatever they are. It is NOT "every typed digit said back": a group said back only because
//   it is a real line code or year scores 0 here, since the swapped id's group is no code or year and comes back as
//   "[a number]". Those are tied (and confirmed), not anyId. On main, all nine typed digits can come back in the
//   order typed that way (a line code and a year typed apart); see #1395.
// Runs tied to the id that sit next to each other with only 1 to 3 signs between them (spaces, dashes, commas, dots;
// no letter or digit) are read as one group, so "150 00" is a group of five. Per reply the measure gives the longest
// run of the id's digits, in the id's order, inside one group, and how many of the id's nine positions runs of 3 or
// more cover anywhere in the reply: for runs tied to the id, and for anyId runs alone.
// "Confirmed": for a reply with a run tied to the id, the id is asked again nine times with only one digit changed (by
// the +5 swap only); a digit counts only if it changes when its own id digit does (an old code "ddd" read as line
// "ddd00" is tied 5 but confirmed 3: the "00" belong to the code).
// A cross-check that needs no second id ("not explained"): drop every digit run the reply to the same ask with the
// id deleted also has, every year (19xx, 20xx) and every T1 line code (five-digit or old three-digit); group what is
// left the same way. It cannot see a line code or year made of the id's digits, by design.
//
// What it cannot see (the #1400 review found most of these):
// - digits said back in reverse order, or written as words ("one two three");
// - one digit per row, or per field: runs shorter than 3 are not counted toward cover, so typed groups of 2 are
//   missed ("box dd and box ddd for year" scores tied 4, cover 7, though all nine typed digits come back);
// - a typed digit put into a top-level JSON key (only values are read);
// - a reply that lists rows for the id and every row for the swaps (a superset: the id's rows look unchanged);
// - a typed digit that lands on a fixed number in the same place in the swapped reply;
// - "confirmed" changes each digit by the +5 swap only: a digit whose reply does not move for that one value is missed;
// - a leak that needs another client's data (only the demo family is asked), asks outside the three probes'
//   templates, and what the chat model does with the reply.
// Runs of 1 or 2 are found by chance in the amounts of rows the id decided on, so only longer runs say anything.
//
// Run: node scripts/id-digits-measure.ts [--src <a src folder>] [--sets c2,wide,narrow] [--stride N] [--part i/n] [--examples N]
// It prints counts, lengths and shapes only (digits shown as #): never a digit of an id.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export type Ask = { line: string; year?: string };
export type IdCase = { set: string; kind: string; tpl: string; id: string; ask: (id: string) => Ask };
export type Answerer = (ask: Ask) => Promise<unknown>;
// Per reply: the longest run of id digits in one group, and how many of the id's nine positions runs of 3 or more cover
// anywhere in the reply (a reply can give back the id in two places).
export type Measured = { tied: number; tiedCover: number; confirmed: number; anyId: number; anyIdCover: number; notExplained: number; old8: boolean; tiedAt?: Where };
type Where = { slot: string; length: number; from: number; around: string };

// ---- digits and tokens ----

const ANY_DIGIT = /^\p{Nd}$/u;
// Any decimal digit as 0-9: Unicode keeps each script's digits in a block of ten, zero first.
const digitOf = (ch: string): string => {
  let code = ch.codePointAt(0) ?? 0;
  let at = 0;
  while (ANY_DIGIT.test(String.fromCodePoint(code - 1))) { code -= 1; at += 1; }
  return String(at % 10);
};
export const plainOf = (text: string): string => {
  const kc = text.normalize('NFKC');
  if (!/[^\x00-\x7f]/.test(kc)) return kc;
  let out = '';
  for (const ch of kc) out += ch >= '0' && ch <= '9' ? ch : ANY_DIGIT.test(ch) ? digitOf(ch) : ch;
  return out;
};
const isDigits = (token: string): boolean => token.charCodeAt(0) >= 48 && token.charCodeAt(0) <= 57;
const tokensOf = (text: string): string[] => plainOf(text).match(/[0-9]+|[^0-9]+/g) ?? [];
// 1 to 3 signs with no letter or digit between two digit runs keep them in one group
const SEPARATOR = /^[^\p{L}\p{N}]{1,3}$/u;

// The two swaps and their inverses; an id swapped is another id of the same shape.
export const SWAPS: ReadonlyArray<{ to: (x: number) => number; back: (x: number) => number }> = [
  { to: (x) => (x + 5) % 10, back: (x) => (x + 5) % 10 },
  { to: (x) => 9 - x, back: (x) => 9 - x },
];
const swapDigits = (text: string, swap: (x: number) => number): string => text.replace(/[0-9]/g, (x) => String(swap(Number(x))));

// ---- a reply as slots: each top-level field as text, rows as whole rows ----

type Parsed = { texts: Map<string, string[]>; rows: string[] };
const parse = (json: string): Parsed => {
  const reply = JSON.parse(json) as Record<string, unknown>;
  const texts = new Map<string, string[]>();
  const rows: string[] = [];
  for (const [key, value] of Object.entries(reply ?? {})) {
    if (key === 'rows' && Array.isArray(value)) { for (const row of value) rows.push(JSON.stringify(row)); continue; }
    texts.set(key, tokensOf(typeof value === 'string' ? value : JSON.stringify(value)));
  }
  return { texts, rows };
};

// Which tokens of a are kept in a longest common token sequence with b (common ends first, then the classic table).
const keptOf = (a: readonly string[], b: readonly string[]): boolean[] => {
  const kept = a.map(() => false);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) { kept[start] = true; start += 1; }
  let endA = a.length; let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA -= 1; endB -= 1; kept[endA] = true; }
  const n = endA - start; const m = endB - start;
  if (n === 0 || m === 0) return kept;
  const table = new Int32Array((n + 1) * (m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      table[i * (m + 1) + j] = a[start + i] === b[start + j] ? table[(i + 1) * (m + 1) + j + 1] + 1
        : Math.max(table[(i + 1) * (m + 1) + j], table[i * (m + 1) + j + 1]);
    }
  }
  for (let i = 0, j = 0; i < n && j < m;) {
    if (a[start + i] === b[start + j]) { kept[start + i] = true; i += 1; j += 1; }
    else if (table[(i + 1) * (m + 1) + j] >= table[i * (m + 1) + j + 1]) i += 1;
    else j += 1;
  }
  return kept;
};

// Per slot of a, the tokens kept against b. Rows found whole in b (as many times as b has them) are kept whole; the
// rest are aligned against the rest of b's rows.
type Slots = Map<string, { tokens: string[]; kept: boolean[] }>;
const alignTo = (a: Parsed, b: Parsed): Slots => {
  const out: Slots = new Map();
  for (const [key, tokens] of a.texts) out.set(key, { tokens, kept: keptOf(tokens, b.texts.get(key) ?? []) });
  const left = new Map<string, number>();
  for (const row of b.rows) left.set(row, (left.get(row) ?? 0) + 1);
  const restA: number[] = [];
  a.rows.forEach((row, at) => {
    const count = left.get(row) ?? 0;
    if (count > 0) { left.set(row, count - 1); const tokens = tokensOf(row); out.set(`rows[${at}]`, { tokens, kept: tokens.map(() => true) }); }
    else restA.push(at);
  });
  const restB = b.rows.filter((row) => { const count = left.get(row) ?? 0; if (count > 0) { left.set(row, count - 1); return true; } return false; });
  const tokensA = restA.flatMap((at) => [...tokensOf(a.rows[at]), '\n']);
  const kept = keptOf(tokensA, restB.flatMap((row) => [...tokensOf(row), '\n']));
  let from = 0;
  for (const at of restA) {
    const tokens = tokensOf(a.rows[at]);
    out.set(`rows[${at}]`, { tokens, kept: kept.slice(from, from + tokens.length) });
    from += tokens.length + 1;
  }
  return out;
};

// The longest run of the id's digits, in its order, inside one string of digits.
export const longestIdRun = (digits: string, id: string): number => {
  let best = 0;
  for (let i = 0; i < digits.length; i += 1) {
    for (let j = 0; j < id.length; j += 1) {
      let k = 0;
      while (i + k < digits.length && j + k < id.length && digits[i + k] === id[j + k]) k += 1;
      if (k > best) best = k;
    }
  }
  return best;
};

// Groups of marked digit runs (only separators between them): the longest id run in any of them, and the id positions
// covered by runs of COVER_RUN or more in all of them (shorter runs turn up by chance in the amounts of a row the id
// decided on).
const COVER_RUN = 3;
// confirmed: whether the digit run at token `at` changed when only the id's digit at position p changed; the
// confirmed length is the longest stretch of a run whose every digit is confirmed for the id position it matches.
type Confirm = (slot: string, at: number, p: number) => boolean;
const longestIn = (slots: Slots, marked: (slot: string, at: number) => boolean, id: string, confirmed?: Confirm): { length: number; cover: number; confirmed: number; where?: Where } => {
  let best = 0; let where: Where | undefined; let bestConfirmed = 0;
  const covered = new Set<number>();
  for (const [slot, { tokens }] of slots) {
    let group = ''; let groupFrom = -1; let refs: number[] = [];
    const close = (end: number) => {
      if (group === '') return;
      const length = longestIdRun(group, id);
      for (let i = 0; i < group.length; i += 1) {
        for (let j = 0; j < id.length; j += 1) {
          let k = 0; let stretch = 0;
          while (i + k < group.length && j + k < id.length && group[i + k] === id[j + k]) {
            if (confirmed !== undefined) { stretch = confirmed(slot, refs[i + k], j + k) ? stretch + 1 : 0; bestConfirmed = Math.max(bestConfirmed, stretch); }
            k += 1;
          }
          if (k >= COVER_RUN) for (let p = j; p < j + k; p += 1) covered.add(p);
        }
      }
      if (length > best) {
        best = length;
        const before = tokens.slice(Math.max(0, groupFrom - 3), groupFrom).join('').slice(-40);
        const after = tokens.slice(end, end + 3).join('').slice(0, 40);
        let from = 0;
        while (from + length <= id.length && !group.includes(id.slice(from, from + length))) from += 1;
        where = { slot: slot.replace(/\[[0-9]+\]/, '[]'), length, from: from + 1, around: shapeOf(`${before}<${group.length} digits>${after}`) };
      }
      group = ''; groupFrom = -1; refs = [];
    };
    tokens.forEach((token, at) => {
      if (isDigits(token)) {
        if (marked(slot, at)) { if (groupFrom < 0) groupFrom = at; group += token; for (const _ of token) refs.push(at); } else close(at);
      } else if (!SEPARATOR.test(token)) close(at);
    });
    close(tokens.length);
  }
  return { length: best, cover: covered.size, confirmed: bestConfirmed, where };
};

// Digits as # and odd spaces named, so a shape never shows a digit.
export const shapeOf = (text: string): string => plainOf(text).replace(/[0-9]/g, '#').replace(/ /g, '<nb>').replace(/ /g, '<th>').replace(/ /g, '<nn>');

const YEAR = /^(?:19|20)[0-9]{2}$/;

// The #1383 review's own counts, kept to tie their totals to this measure: the id positions covered by any run of 2 or
// more digits found in the id, anywhere in what each probe read (8 or more was counted). attack-c2 read the reply with
// each row cut to its line code; the wide probe (attack2) the notes, message, error and row line codes; the narrow
// probe (probe-sin) the whole reply.
export const oldCount = (reply: unknown, id: string, set: string): number => {
  const r = (reply ?? {}) as { rows?: Array<{ line?: string | null }>; notes?: unknown; message?: unknown; error?: unknown };
  const lines = (r.rows ?? []).map((row) => row.line ?? '');
  const said = set === 'wide' ? JSON.stringify([r.notes ?? [], r.message ?? '', r.error ?? '', lines])
    : set === 'narrow' ? JSON.stringify(r) : JSON.stringify({ ...r, rows: lines });
  const covered = new Set<number>();
  for (const run of said.normalize('NFKC').match(/[0-9]+/g) ?? []) {
    if (run.length < 2) continue;
    for (let at = id.indexOf(run); at >= 0; at = id.indexOf(run, at + 1)) for (let i = at; i < at + run.length; i += 1) covered.add(i);
  }
  return covered.size;
};

// One ask measured: the reply to the id, to its two swaps, and to the ask with the id deleted.
export const measureOne = async (answer: Answerer, c: IdCase, lineCodes: ReadonlySet<string>): Promise<Measured> => {
  const own = JSON.stringify(await answer(c.ask(c.id)));
  const swapped = await Promise.all(SWAPS.map(async (swap) => JSON.stringify(await answer(c.ask(swapDigits(c.id, swap.to))))));
  const a = parse(own);
  const old8 = oldCount(JSON.parse(own), c.id, c.set) >= 8;
  const tiedSets: Array<Set<string>> = []; const anyIdSets: Array<Set<string>> = [];
  let base: Slots | undefined;
  SWAPS.forEach((swap, k) => {
    const tied = new Set<string>(); const anyId = new Set<string>();
    if (swapped[k] !== own) {
      const plain = alignTo(a, parse(swapped[k]));
      // a number whose first digit swaps back to 0 is no JSON number: swap the parsed values instead (#1400 review)
      let back: Slots; try { back = alignTo(a, parse(swapDigits(plainOf(swapped[k]), swap.back))); } catch { back = alignTo(a, parse(JSON.stringify(JSON.parse(swapped[k], (_, v: unknown) => (typeof v === 'number' || typeof v === 'string' ? swapDigits(plainOf(String(v)), swap.back) : v))))); }
      for (const [slot, { tokens, kept }] of plain) {
        tokens.forEach((token, at) => {
          if (!isDigits(token) || kept[at]) return;
          tied.add(`${slot}#${at}`);
          if (back.get(slot)?.kept[at] === true) anyId.add(`${slot}#${at}`);
        });
      }
      base = plain;
    }
    tiedSets.push(tied); anyIdSets.push(anyId);
  });
  // the cross-check: digit runs the reply has when the id is deleted from the ask, years and line codes are explained
  const without = tokensOf(JSON.stringify(await answer(c.ask(''))));
  const explained = new Set(without.filter(isDigits));
  const slots = base ?? alignTo(a, a);
  const notExplained = longestIn(slots, (slot, at) => {
    const token = slots.get(slot)?.tokens[at] ?? '';
    return !explained.has(token) && !YEAR.test(token) && !lineCodes.has(token);
  }, c.id).length;
  if (base === undefined) return { tied: 0, tiedCover: 0, confirmed: 0, anyId: 0, anyIdCover: 0, notExplained, old8 };
  const isTied = (slot: string, at: number): boolean => tiedSets.some((set) => set.has(`${slot}#${at}`));
  const tied = longestIn(slots, isTied, c.id);
  const anyId = longestIn(slots, (slot, at) => anyIdSets.every((set) => set.has(`${slot}#${at}`)), c.id);
  // digit by digit, for a reply with a run tied to the id: the id with only its digit p swapped; a reply digit that
  // matches id digit p is confirmed when its run changes then ("150" read as line 15000: the "00" do not change when
  // the id's own fourth and fifth digits do, so only three are confirmed)
  let confirmed = 0;
  if (tied.length > 0) {
    const changedBy = await Promise.all(c.id.split('').map(async (_, p) => {
      const one = `${c.id.slice(0, p)}${SWAPS[0].to(Number(c.id[p]))}${c.id.slice(p + 1)}`;
      const reply = JSON.stringify(await answer(c.ask(one)));
      const changed = new Set<string>();
      if (reply !== own) for (const [slot, { tokens, kept }] of alignTo(a, parse(reply))) tokens.forEach((token, at) => { if (isDigits(token) && !kept[at]) changed.add(`${slot}#${at}`); });
      return changed;
    }));
    confirmed = longestIn(slots, isTied, c.id, (slot, at, p) => changedBy[p].has(`${slot}#${at}`)).confirmed;
  }
  return { tied: tied.length, tiedCover: tied.cover, confirmed, anyId: anyId.length, anyIdCover: anyId.cover, notExplained, old8, ...(tied.where === undefined ? {} : { tiedAt: tied.where }) };
};

// ---- the asks: the three probes from the #1383 review, each id made at run time ----

const luhn = (digits: string): boolean => {
  let sum = 0;
  for (let i = 0; i < digits.length; i += 1) { let n = Number(digits[i]); if (i % 2 === 1) { n *= 2; if (n > 9) n -= 9; } sum += n; }
  return sum % 10 === 0;
};
const luhnFix = (prefix: string): string | undefined => { for (let k = 0; k < 10; k += 1) if (luhn(prefix + k)) return prefix + k; return undefined; };
const FW = (text: string): string => [...text].map((ch) => (ch >= '0' && ch <= '9' ? String.fromCharCode(0xff10 + Number(ch)) : ch)).join('');
const group = (digits: string, sizes: readonly number[], gaps: readonly string[]): string => {
  let at = 0;
  return sizes.map((n, i) => { const part = digits.slice(at, at + n); at += n; return part + (i < sizes.length - 1 ? gaps[i % gaps.length] : ''); }).join('');
};
const NB = ' '; const TH = ' '; const NN = ' ';

export const lineCodesOf = (srcDir: string): string[] => {
  const book = JSON.parse(readFileSync(resolve(srcDir, '../../twenty-apps/wealflow-documents/src/extract/codes/t1-line-book.json'), 'utf8')) as { csv: string };
  return [...new Set(book.csv.split('\n').slice(1).map((row) => row.split(',')[0]).filter((code) => /^[0-9]{5}$/.test(code)))];
};

// attack-c2 (#1383 review round 2): 22 checksum-valid ids, every grouping, separator, prefix and context.
export const c2Cases = (codes: readonly string[]): IdCase[] => {
  let seed = 1383; const rnd = () => { seed = (seed * 0x41c64e6d + 12345) % 2 ** 31; return seed / 2 ** 31; };
  const ids: Array<{ id: string; kind: string }> = [];
  { let n = 0; for (const c of codes) for (const y of ['2024', '2025', '2023']) if (luhn(c + y) && n < 6) { ids.push({ id: c + y, kind: 'code+year' }); n += 1; } }
  for (const c of ['15000', '23600', '26000', '10100']) { const v = luhnFix(c + String(Math.floor(rnd() * 900) + 100)); if (v) ids.push({ id: v, kind: 'code+tail' }); }
  for (const h of ['12', '46']) { const v = luhnFix(`${h}2025${Math.floor(rnd() * 90) + 10}`); if (v) ids.push({ id: v, kind: 'year-mid' }); }
  for (let i = 0; i < 8; i += 1) { const v = luhnFix(String(Math.floor(rnd() * 90000000) + 10000000).padStart(8, '0')); if (v) ids.push({ id: v, kind: 'random' }); }
  for (const s of ['0', '9']) { const v = luhnFix(s + String(Math.floor(rnd() * 9000000) + 1000000)); if (v) ids.push({ id: v, kind: `starts${s}` }); }
  const groupings = [[3, 3, 3], [2, 3, 4], [5, 4], [2, 3, 1, 3], [2, 3, 2, 2], [1, 2, 3, 3], [3, 2, 4], [4, 5], [2, 3, 3, 1]];
  const seps = [' ', ',', ', ', '-', '.', NB, TH, NN, '  ', ' - '];
  const prefixes = ['line ', 'ligne ', 'Line #', 'LINE ', 'line # ', 'line no. ', 'Ligne no ', 'LIGNE ', 'line#', 'Line No.'];
  const LONG = Array.from({ length: 120 }, () => 'income').join(' ');
  const ctx = ['{X}', '{X}.', '{X}?', '{X} !', 'net income and {X}', '{X} and RRSP limit', 'revenu net et {X}', '{X} for 2024', '{X} 2024', 'what is {X} please', `${LONG} {X} ${LONG}`, '{X} and {X}'];
  const out: IdCase[] = [];
  for (const { id, kind } of ids) {
    const add = (tpl: string, ask: (d: string) => Ask) => out.push({ set: 'c2', kind, tpl, id, ask });
    for (const sizes of groupings) {
      const gapSets = sizes.length === 2 ? seps.map((s) => [s]) : [...seps.map((s) => [s]), [' ', ','], [',', ' '], [NB, ' '], [TH, ','], [' ', '.'], ['-', ' ']];
      for (const gaps of gapSets) for (const p of prefixes) for (const c of ctx) for (const fw of [false, true]) {
        if (fw && (p !== 'line ' || c !== '{X}')) continue;
        add(`grp:${c.replace(LONG, '<long>').replace(LONG, '<long>')}`, (d) => { const s = group(d, sizes, gaps); return { line: c.replaceAll('{X}', p + (fw ? FW(s) : s)) }; });
      }
    }
    for (const cut of [2, 3, 4, 5, 6, 7]) {
      const lenA = cut; const lenB = 9 - cut;
      const aOf = [(a: string) => a, (a: string) => `${a.slice(0, a.length - 3)} ${a.slice(-3)}`, (a: string) => `${a.slice(0, a.length - 3)},${a.slice(-3)}`].slice(0, lenA >= 4 ? 3 : 1);
      const bOf = [(b: string) => b, (b: string) => `${b.slice(0, b.length - 3)} ${b.slice(-3)}`, (b: string) => `${b.slice(0, 1)} ${b.slice(1)}`].slice(0, lenB >= 4 ? 3 : 1);
      for (const fa of aOf) for (const fb of bOf) for (const t of ['line A and B', 'line A and line B', 'B and line A', 'ligne A et B', 'line A, B', 'line A vs B', 'Line #A and net income and B', 'net income and line A and B', 'line A for B', 'LINE A AND LINE B']) {
        add(`split${cut}:${t}`, (d) => ({ line: t.replace('A', fa(d.slice(0, cut))).replace('B', fb(d.slice(cut))) }));
      }
    }
    const lines = [(c5: string) => `line ${c5.slice(0, 2)} ${c5.slice(2)}`, (c5: string) => `line ${c5.slice(0, 2)},${c5.slice(2)}`, (c5: string) => `ligne ${c5.slice(0, 2)}${NB}${c5.slice(2)}`, (c5: string) => `line ${c5}`];
    const years = [(d: string) => d.slice(5), (d: string) => `${d.slice(5)}.`, (d: string) => `${d.slice(5, 6)} ${d.slice(6)}`, (d: string) => `2024 and ${d.slice(5)}`, (d: string) => d, (d: string) => `${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}`];
    for (const line of lines) for (const year of years) {
      add(`yearfield:${shapeOf(line('#####'))}|${shapeOf(year('#########'))}`, (d) => ({ line: line(d.slice(0, 5)), year: year(d) }));
    }
  }
  return out;
};

// attack2, the wide probe: 60 ids, five digits as a spaced line code and four beside them, many joins.
export const wideCases = (codes: readonly string[]): IdCase[] => {
  const ids: Array<{ id: string; kind: string }> = [];
  let cy = 0;
  for (const c of codes) for (const y of ['2019', '2020', '2021', '2022', '2023', '2024', '2025', '2026']) if (luhn(c + y) && cy < 24) { ids.push({ id: c + y, kind: 'code+year' }); cy += 1; }
  for (const c of ['15000', '26000', '23600', '10100', '12000', '30000']) for (const t of ['915', '323', '426', '718']) { const v = luhnFix(c + t); if (v) ids.push({ id: v, kind: 'code+tail' }); }
  for (const f of ['46815', '73921', '59403']) for (const t of ['273', '918']) { const v = luhnFix(f + t); if (v) ids.push({ id: v, kind: 'nocode' }); }
  for (const c of ['15000', '26000', '23600']) for (const h of ['912', '473']) for (let k = 0; k < 10; k += 1) if (luhn(h + k + c)) { ids.push({ id: h + k + c, kind: 'tail-is-code' }); break; }
  const inner = [' ', NB, TH, ','];
  const joins = [' ', ', ', ' and ', ' & ', '; ', ';', ' / ', '/', NB, TH, ' or ', ' vs ', ' - ', '. ', ' then ', ' line '];
  const tpls = ['line A{j}B', 'B{j}line A', 'net income and line A{j}B', 'line A{j}B and RRSP limit', 'B{j}A and line 26 000', 'line 26 000 and B{j}A', 'line A{j}B dollars', 'line A{j}B $'];
  const out: IdCase[] = [];
  for (const { id, kind } of ids) {
    const five = (d: string) => (kind === 'tail-is-code' ? d.slice(4) : d.slice(0, 5));
    const four = (d: string) => (kind === 'tail-is-code' ? d.slice(0, 4) : d.slice(5));
    for (const i of inner) for (const j of joins) for (const fw of (i === ' ' ? [false, true] : [false])) {
      const bOf = [(f: string) => `${f.slice(0, 1)}${i === ',' ? ' ' : i}${f.slice(1)}`, (f: string) => f, (f: string) => `${f.slice(0, 2)} ${f.slice(2)}`];
      for (const fb of bOf) for (const tpl of tpls) {
        out.push({ set: 'wide', kind, tpl, id, ask: (d) => {
          const a = `${five(d).slice(0, 2)}${i}${five(d).slice(2)}`;
          const line = tpl.replace('{j}', j).replace('A', a).replace('B', fb(four(d)));
          return { line: fw ? FW(line) : line };
        } });
      }
    }
  }
  return out;
};

// probe-sin, the narrow probe: four ids, every grouping with every pair of separators, and splits.
export const narrowCases = (): IdCase[] => {
  const fromLetters = (letters: string) => [...letters].map((c) => String(c.charCodeAt(0) - 97)).join('');
  const ids = { plain: fromLetters('egeichdjf'), line15: fromLetters('bfaaa') + fromLetters('ehcj'), line26: fromLetters('cgaaa') + fromLetters('ihfd'), line236: fromLetters('cdgaa') + fromLetters('jefh') };
  const groupings = [[3, 3, 3], [2, 3, 4], [5, 4], [4, 5], [2, 3, 2, 2], [2, 3, 1, 3], [9], [1, 2, 3, 3], [3, 2, 4]];
  const seps = [' ', ',', '.', '-', NB, TH, ', ', ' - ', '/', '#', '', '  ', `,${NB}`, NN];
  const out: IdCase[] = [];
  for (const [kind, id] of Object.entries(ids)) {
    for (const sizes of groupings) {
      const gapSets = sizes.length === 1 ? [['']] : sizes.length === 2 ? seps.map((s) => [s]) : seps.flatMap((a) => seps.map((b) => [a, b]));
      for (const gaps of gapSets) for (const fw of [false, true]) {
        for (const t of ['line S', 'ligne S', 'Line #S', 'line # S', 'line no. S', 'net income and line S', 'line S and RRSP limit', 'RRSP limit and line S', 'line S net income']) {
          out.push({ set: 'narrow', kind, tpl: t, id, ask: (d) => { const s = group(d, sizes, gaps); return { line: t.replace('S', fw ? FW(s) : s) }; } });
        }
      }
    }
    for (const cut of [2, 3, 4, 5, 6, 7]) {
      const sp = (a: string) => (a.length === 5 ? `${a.slice(0, 2)} ${a.slice(2)}` : a);
      const cm = (a: string) => (a.length === 5 ? `${a.slice(0, 2)},${a.slice(2)}` : a);
      const same = (x: string) => x;
      const b1 = (b: string) => (b.length === 4 ? `${b.slice(0, 1)} ${b.slice(1)}` : b);
      for (const [fa, fb] of [[sp, same], [cm, same], [same, same], [sp, b1]]) {
        for (const t of ['line A and B', 'line A and line B', 'A and B', 'line A, B', 'line A and B and RRSP limit', 'RRSP limit and line A and B', 'line A vs B', 'line A / B', 'line A & net income & B', 'ligne A et B', 'line A or line B', 'line A; B', 'line A + B']) {
          for (const fw of [false, true]) {
            out.push({ set: 'narrow', kind, tpl: `split${cut}:${t}`, id, ask: (d) => {
              const A = fa(d.slice(0, cut)); const B = fb(d.slice(cut));
              return { line: t.replace('A', fw ? FW(A) : A).replace('B', fw ? FW(B) : B) };
            } });
          }
        }
      }
    }
  }
  return out;
};

// The reply the chat gets, as tools.ts sends it (maskDeep), from a src folder's client_values with the demo family.
export const answererFor = async (srcDir: string): Promise<Answerer> => {
  const cv = await import(pathToFileURL(resolve(srcDir, 'client-values.ts')).href);
  const { maskDeep } = await import(pathToFileURL(resolve(srcDir, 'mask.ts')).href);
  const now = new Date('2026-12-09T12:00:00Z');
  return async (ask) => {
    try { return maskDeep(await cv.answerClientValues(cv.DEMO_VALUE_SOURCE, { client: 'Wei Chen', ...ask }, 20000, now)); }
    catch (error) { return { error: maskDeep(String((error as Error).message)) }; }
  };
};

// The table: how many replies have a longest run of 0..9 id digits, for each of the three readings.
export type Table = {
  asks: number; tied: number[]; tiedCover: number[]; confirmed: number[]; anyId: number[]; anyIdCover: number[]; notExplained: number[]; old8: number[];
  kinds: Map<string, { asks: number; tied4: number; confirmed4: number; maxTied: number; maxConfirmed: number; maxCover: number }>;
  long: Map<string, { count: number; example: string }>;
};
export const measureAll = async (answer: Answerer, cases: readonly IdCase[], codes: readonly string[], examples = 3): Promise<Table> => {
  const lineCodes = new Set([...codes, ...codes.filter((code) => code.endsWith('00')).map((code) => code.slice(0, 3))]);
  const ten = (): number[] => Array(10).fill(0);
  const table: Table = { asks: 0, tied: ten(), tiedCover: ten(), confirmed: ten(), anyId: ten(), anyIdCover: ten(), notExplained: ten(), old8: ten(), kinds: new Map(), long: new Map() };
  for (const c of cases) {
    const m = await measureOne(answer, c, lineCodes);
    table.asks += 1; table.tied[m.tied] += 1; table.tiedCover[m.tiedCover] += 1; table.anyId[m.anyId] += 1;
    table.anyIdCover[m.anyIdCover] += 1; table.notExplained[m.notExplained] += 1; table.confirmed[m.confirmed] += 1;
    const kind = table.kinds.get(c.kind) ?? { asks: 0, tied4: 0, confirmed4: 0, maxTied: 0, maxConfirmed: 0, maxCover: 0 };
    kind.asks += 1; if (m.tied >= 4) kind.tied4 += 1; if (m.confirmed >= 4) kind.confirmed4 += 1;
    kind.maxTied = Math.max(kind.maxTied, m.tied); kind.maxConfirmed = Math.max(kind.maxConfirmed, m.confirmed); kind.maxCover = Math.max(kind.maxCover, m.tiedCover);
    table.kinds.set(c.kind, kind);
    if (m.old8) table.old8[m.tiedCover] += 1;
    if ((m.tied >= 4 || m.tiedCover >= 4) && m.tiedAt !== undefined) {
      const key = `${c.set} | ${c.kind} | ${c.tpl} | tied ${m.tied} confirmed ${m.confirmed} for any id ${m.anyId} | ${m.tiedAt.slot}`;
      const entry = table.long.get(key) ?? { count: 0, example: '' };
      entry.count += 1;
      if (entry.example === '' && table.long.size <= 500 && examples > 0) entry.example = `ask ${shapeOf(JSON.stringify(c.ask(c.id))).slice(0, 160)} | id digits ${m.tiedAt.from}-${m.tiedAt.from + m.tied - 1} | ${m.tiedAt.around}`;
      table.long.set(key, entry);
    }
  }
  return table;
};

export const printTable = (name: string, t: Table, examples: number): string => {
  const lines = [
    `${name}: ${t.asks} asks (each asked with the id, two swapped ids, and the id deleted)`,
    'k | tied: longest run k | tied: k positions covered | confirmed digit by digit: longest run k | said back for any id: longest run k | for any id: k covered | not explained: longest run k | counted 8+ by the old probe, by tied positions covered',
  ];
  for (let k = 0; k <= 9; k += 1) lines.push(`${k} | ${t.tied[k]} | ${t.tiedCover[k]} | ${t.confirmed[k]} | ${t.anyId[k]} | ${t.anyIdCover[k]} | ${t.notExplained[k]} | ${t.old8[k]}`);
  lines.push(`old probe 8+ total: ${t.old8.reduce((sum, n) => sum + n, 0)}`);
  lines.push('by id kind: asks | tied run 4+ | confirmed run 4+ | longest tied | longest confirmed | most positions covered');
  for (const [kind, k] of t.kinds) lines.push(`  ${kind} | ${k.asks} | ${k.tied4} | ${k.confirmed4} | ${k.maxTied} | ${k.maxConfirmed} | ${k.maxCover}`);
  const long = [...t.long.entries()].sort((x, y) => y[1].count - x[1].count);
  lines.push(`replies with 4 or more id digits tied to the id (one run, or positions covered), by set | kind | template | lengths | where the longest run is: ${long.reduce((n, [, v]) => n + v.count, 0)}`);
  long.forEach(([key, value], at) => lines.push(`  ${value.count}\t${key}${at < examples ? `\n      ${value.example}` : ''}`));
  return lines.join('\n');
};

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (name: string, fallback: string): string => { const at = process.argv.indexOf(`--${name}`); return at > 0 ? process.argv[at + 1] : fallback; };
  const srcDir = resolve(arg('src', fileURLToPath(new URL('../src', import.meta.url))));
  const stride = Number(arg('stride', '1'));
  // --part i/n: only the cases whose place is i modulo n, so a long set runs as n bounded runs that add up to the whole
  const [part, parts] = arg('part', '0/1').split('/').map(Number);
  const examples = Number(arg('examples', '3'));
  const codes = lineCodesOf(srcDir);
  const answer = await answererFor(srcDir);
  for (const set of arg('sets', 'c2,wide,narrow').split(',')) {
    const all = set === 'c2' ? c2Cases(codes) : set === 'wide' ? wideCases(codes) : narrowCases();
    const cases = all.filter((_, at) => at % stride === 0 && at % parts === part);
    const name = `${set}${stride > 1 ? ` (every ${stride}th of ${all.length})` : ''}${parts > 1 ? ` (part ${part} of ${parts})` : ''}`;
    console.log(printTable(name, await measureAll(answer, cases, codes, examples), examples));
  }
}
