import { factTitle, isSinFact, supportingForm } from '../../twenty-apps/wealflow-documents/src/review/facts-pane-model.ts';
import { askedWords, fieldWords, matchesWords, splitYears, stem, yearAsked, type YearAsked } from '../../twenty-apps/wealflow-documents/src/client-values/field-words.ts';
import { csvRows } from '../../twenty-apps/wealflow-documents/src/extract/python-text.ts';
import T1_BOOK_FILE from '../../twenty-apps/wealflow-documents/src/extract/codes/t1-line-book.json' with { type: 'json' };
import NOA_ROWS_FILE from '../../twenty-apps/wealflow-documents/src/extract/codes/noa-rows.json' with { type: 'json' };
import GIFI_FILE from '../../twenty-apps/wealflow-documents/src/extract/codes/gifi.json' with { type: 'json' };
import T2_WORDS_FILE from '../../twenty-apps/wealflow-documents/src/extract/codes/t2-words.json' with { type: 'json' };
import T2_LINES_FILE from '../../twenty-apps/wealflow-documents/src/extract/codes/t2-lines.json' with { type: 'json' };
import T1_PAGE_KINDS from '../../twenty-apps/wealflow-documents/src/extract/codes/t1-page-kinds.json' with { type: 'json' };
import { isDemoMode, type WealFlowConfig } from './config.ts';
import { readPage, type RawRecord } from './crm.ts';
import { maskSin, sinShaped } from './mask.ts';
import {
  amountCents,
  clientName,
  crmClientSource,
  documentLabel,
  familyRank,
  findOneClient,
  formName,
  howManyMatch,
  isSettledBlank,
  KEY_FIGURES,
  matchesFigure,
  money,
  OTHER_PEOPLE,
  ownerIs,
  pickMessage,
  storedValue,
  taxYearOf,
  unsureWhy,
  UUID,
  yearOf,
  type ClientKind,
  type ClientMatch,
  type ClientSource,
} from './pages-data/client.ts';
import { DEMO_CLIENT_SOURCE } from './ui/demo/client.ts';

// #1319: "what is X for client Y in year Z" in the chat. One client's stored values, each with its line code and the
// return's line name (the client page's and Check answers' names), its tax year, its document and whether a person
// has checked it. Reads only that client's documents and values; never a SIN, never a save. Unsure and held values
// are marked in the answer so the model says so before anyone relies on them.

export const MAX_ROWS = 100;
export const VALUES_DEADLINE_MS = 20000;
// One client's stored values are listed up to this many (10 pages of 200); past it the answer says not all were read.
const FACTS_PER_PAGE = 200;
const MAX_FACT_PAGES = 10;
// Values are read by id, this many a request.
const IDS_PER_READ = 100;
// A value that is not an amount is text read from a form: kept short.
const MAX_TEXT = 120;
// #1324: the advisor's own words said back (the line asked) are kept this short.
const MAX_ECHO = 60;

export type ValueStatus = 'checked' | 'unsure' | 'held';
export type ValueRow = {
  value: string;
  line: string | null;
  name: string;
  taxYear: number | null;
  // only when the value is for another year than its form (a notice's RRSP limit is for the next year)
  forYear?: number;
  document: string;
  status: ValueStatus;
  // unsure and held rows only, starting UNSURE: or HELD:
  reason?: string;
};

export type ClientValuesAnswer =
  | { found: 'sin'; message: string }
  | { found: 'business number'; message: string }
  | { found: 'none'; message: string }
  | { found: 'several'; message: string; matches: ClientMatch[] }
  // #1365: one client that only part of the name matches
  | { found: 'pick'; message: string; matches: ClientMatch[] }
  | { found: 'timeout'; message: string }
  | {
    found: 'client';
    client: { id: string; kind: ClientKind; name: string };
    asked: { years: number[]; line?: string };
    rows: ValueRow[];
    total: number;
    // #1324: the client's documents in the asked years (or with no year yet) that are still being read or could not be
    // read, so a missing value is never said to be not on file
    unread: UnreadDocument[];
    notes: string[];
  };
export type UnreadDocument = { document: string; state: 'being read' | 'could not be read' };

export type ClientValuesAsk = { client: string; year?: string; line?: string };

// Where the values come from: the CRM, or the made-up demo family (no CRM call at all). Two reads: first what each
// stored value is (its field, year and review state, never the value), then the values of only the rows the answer
// lists. So a SIN stored under its own field is never asked for, and a big client's other values are never read.
// complete is false when the first read stopped at its cap or its deadline.
// #1324: a line asked by code, by an old three-digit code or by the words advisors use for it: its line codes, and the
// notice rows with no code that are the same figure (the notice's refund).
// #1365: orElse, the nearby line read with it and shown when it has no value; note, said with its rows.
export type LineTarget = { codes: readonly string[]; fields: readonly string[]; orElse?: readonly string[]; note?: string };
export type ValueSource = {
  clients: ClientSource;
  facts: (kind: ClientKind, id: string, line: LineTarget | undefined, open: () => boolean) => Promise<{ records: RawRecord[]; complete: boolean }>;
  values: (kind: ClientKind, id: string, factIds: readonly string[]) => Promise<RawRecord[]>;
};

export const NAME_FIELDS = 'id,fieldName,status,extractionState,valueYear,valueYearBasis,subject,extractedDocument';
export const VALUE_FIELDS = 'id,extractedValue,editedValue,holdReason';

const textOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

// The NOA's income figures carry no line code in their names; asked by code, they come back beside the T1's line.
const noaFieldsFor = (code: string): string[] => KEY_FIGURES
  .filter((family) => family.family === 'NOA')
  .flatMap((family) => family.figures)
  .flatMap((figure) => (figure.code === code && figure.field !== undefined ? [figure.field] : []));

// A code is digits only and a field one of the fixed names below, so each goes into the filter as is; anything else
// is left out.
const codeFilter = (line: LineTarget): string => {
  const codes = [...line.codes, ...(line.orElse ?? [])].filter((code) => /^[0-9]{3,5}$/.test(code));
  const exact = [...new Set([...codes.flatMap(noaFieldsFor), ...line.fields])].filter((field) => /^[a-z0-9_.]+$/.test(field));
  const parts = [...codes.map((code) => `fieldName[ilike]:"%${code}%"`), ...(exact.length === 0 ? [] : [`fieldName[in]:[${exact.map((field) => `"${field}"`).join(',')}]`])];
  return parts.length === 1 ? parts[0] : `or(${parts.join(',')})`;
};

export const crmValueSource = (config: WealFlowConfig): ValueSource => ({
  clients: crmClientSource(config),
  facts: async (kind, id, line, open) => {
    const owner = ownerIs(kind, id);
    const filter = line === undefined ? owner : `and(${owner},${codeFilter(line)})`;
    const records: RawRecord[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < MAX_FACT_PAGES; page += 1) {
      if (!open()) return { records, complete: false };
      const result = await readPage(config, 'extractedFacts', { fields: NAME_FIELDS, filter, limit: FACTS_PER_PAGE, after: cursor });
      records.push(...result.records);
      if (!result.hasNextPage || result.endCursor === null) return { records, complete: true };
      cursor = result.endCursor;
    }
    return { records, complete: false };
  },
  values: async (kind, id, factIds) => {
    const reads: Array<Promise<RawRecord[]>> = [];
    for (let start = 0; start < factIds.length; start += IDS_PER_READ) {
      const ids = factIds.slice(start, start + IDS_PER_READ).filter((factId) => UUID.test(factId));
      if (ids.length === 0) continue;
      const filter = `and(${ownerIs(kind, id)},id[in]:[${ids.map((factId) => `"${factId}"`).join(',')}])`;
      reads.push(readPage(config, 'extractedFacts', { fields: VALUE_FIELDS, filter, limit: IDS_PER_READ }).then((page) => page.records));
    }
    return (await Promise.all(reads)).flat();
  },
});

// The demo answers with the same two reads, so it shows what the CRM read would.
const pick = (record: RawRecord, fields: string): RawRecord => Object.fromEntries(fields.split(',').map((field) => {
  const key = field === 'extractedDocument' ? 'extractedDocumentId' : field;
  return [key, record[key] ?? null];
}));

const demoFacts = (kind: ClientKind, id: string): Promise<RawRecord[]> => DEMO_CLIENT_SOURCE.facts(kind, id, { exact: [], starts: [] });

export const DEMO_VALUE_SOURCE: ValueSource = {
  clients: DEMO_CLIENT_SOURCE,
  facts: async (kind, id) => ({ records: (await demoFacts(kind, id)).map((fact) => pick(fact, NAME_FIELDS)), complete: true }),
  values: async (kind, id, factIds) => (await demoFacts(kind, id))
    .filter((fact) => factIds.includes(textOf(fact.id)))
    .map((fact) => pick(fact, VALUE_FIELDS)),
};

// Demo mode never builds a CRM source (the CRM helper also refuses every request in demo mode).
export const valueSourceFor = (config: WealFlowConfig, env: Record<string, string | undefined> = process.env): ValueSource => {
  return config.demo === true || isDemoMode(env) ? DEMO_VALUE_SOURCE : crmValueSource(config);
};

// ---- one stored value as a row ----

const UNSURE_READ = 'UNSURE: read from the form; no advisor has checked it yet.';
const UNSURE_BLANK = 'UNSURE: blank on the form as read; no advisor has checked it.';

const shorten = (text: string, most: number): string => (text.length > most ? `${text.slice(0, most - 1)}…` : text);

// The review state from the first read; an unchecked value needs its hold reason from the second.
// A value that could not be read is held whatever its review state: a row never says checked without its value.
const judged = (fact: RawRecord, value: RawRecord | undefined): { status: ValueStatus; reason?: string } => {
  if (value === undefined) return { status: 'held', reason: 'HELD: the value could not be read just now; ask again.' };
  const status = textOf(fact.status);
  if (status === 'APPROVED' || status === 'EDITED') return { status: 'checked' };
  if (status === 'PENDING') {
    if (isSettledBlank({ ...fact, ...value })) return { status: 'unsure', reason: UNSURE_BLANK };
    const hold = textOf(value.holdReason);
    // Masked before it is cut short, so a cut never leaves part of a SIN behind.
    if (hold !== '') return { status: 'held', reason: `HELD: ${shorten(maskSin(hold), 300)}` };
    if (textOf(fact.extractionState) === 'blank') return { status: 'held', reason: 'HELD: found blank; a person must look at the form.' };
    return { status: 'unsure', reason: UNSURE_READ };
  }
  return { status: 'held', reason: 'HELD: its review state is not one this answer knows; check it in WealFlow.' };
};

// The name and code the client page shows for its key figures; any other value is named the way Check answers names it.
export const titleOf = (fieldName: string, family: string): { name: string; line: string | null } => {
  const figure = KEY_FIGURES.find((setting) => setting.family === family)?.figures.find((setting) => matchesFigure(setting, fieldName));
  const title = factTitle(fieldName);
  if (figure === undefined) return title;
  return { name: figure.name, line: figure.code === '' ? title.line : figure.code };
};

// #1321 review: field names the app's SIN check (isSinFact) does not know, but that still name a SIN: camelCase
// (sinNumber, spouseSin, taxpayerSIN2), the French "numéro d'assurance sociale" and its short form NAS. Their values
// are never read. Over-hiding is the safe side.
const SIN_LIKE_NAMES: readonly RegExp[] = [
  /(?:^|[^a-z])sin(?=[A-Z0-9]|num|no(?:$|[^a-z]))/,
  /[a-z0-9](?:Sin(?=$|[^a-z])|SIN(?=$|[^A-Za-z]))/,
  /assurance.?sociale/i,
  /(?:^|[^a-z0-9])nas(?=$|[^a-z0-9])/i,
];
// #1322: social_ins_number, si_number, ssn, sinumber, a US social security number, and NAS. Checked on the name in
// lower case with each camelCase word split off by "_" (spouseNAS is spouse_nas, socialInsNumber social_ins_number).
// A social security amount (social_security_benefits, a foreign social security pension) is a T1 item, not a SIN.
const SIN_LIKE_WORDS: readonly RegExp[] = [
  /(?:^|[^a-z])social_?ins(?:urance)?(?:$|[^a-z])/,
  /social_?security_?(?:number|num(?:$|[^a-z])|no(?:$|[^a-z]))/,
  /(?:^|[^a-z])si_?(?:number|num|no)(?:$|[^a-z])/,
  /(?:^|[^a-z])ssn(?:$|[^a-z])/,
  /(?:^|[^a-z])sinum/,
  /(?:^|[^a-z])nas(?:$|[^a-z])/,
];
const snakeOf = (fieldName: string): string => fieldName.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
export const namesSin = (fieldName: string): boolean => isSinFact(fieldName)
  || SIN_LIKE_NAMES.some((pattern) => pattern.test(fieldName))
  || SIN_LIKE_WORDS.some((pattern) => pattern.test(snakeOf(fieldName)));
// #1322: a question that asks for a SIN, in any of the ways an advisor would ask it. Such a question is answered
// only with SIN_NEVER_GIVEN, before any read, so the answer is the same whether or not a SIN is stored.
export const SIN_NEVER_GIVEN = 'A SIN is never given in the chat.';
// #1342 review: also the French "NSS" (numéro de sécurité sociale)
const SIN_ASKED_WORDS: ReadonlySet<string> = new Set(['nas', 'ssn', 'nss', 'sins', 'sin#', 'sinumber', 'sinnumber', 'sinno', 'sinnum', 'nasno']);
// "sin" is also Spanish for "without" ("sin impuestos", "sin embargo"). It counts when it is the whole question, its
// first or last word, or sits beside a word an advisor puts next to a SIN ("her SIN", "SIN number", "SIN Wei Chen").
// As the first word it does not count before a word that follows the Spanish "sin".
const SIN_BEFORE: ReadonlySet<string> = new Set(['her', 'his', 'their', 'my', 'your', 'its', 'the', 'a', 's', 'client', 'clients', 'spouse', 'spouses', 'what', 'whats', 'show', 'give', 'get', 'find', 'and', 'or', 'su', 'el', 'numero', 'de']);
const SIN_AFTER: ReadonlySet<string> = new Set(['number', 'numbers', 'num', 'no', '#', 'for', 'of', 'on', 'in', 'is', 'and', 'or', 'please']);
const SPANISH_AFTER_SIN: ReadonlySet<string> = new Set(['embargo', 'impuestos', 'impuesto', 'iva', 'cargo', 'cargos', 'costo', 'coste', 'retencion', 'interes', 'intereses', 'duda', 'el', 'la', 'los', 'las', 'un', 'una', 'que', 'nada', 'ningun', 'ninguna', 'fines', 'deducciones', 'descuento', 'recibo', 'factura']);
// #1342: "Sin el número de Wei": "sin" with a word for a number a few words after it asks for the SIN, even after a
// word that follows the Spanish "sin". "Sin impuestos" and "sin embargo el total" have no such word and still pass.
const SIN_NUMBER_WORDS: ReadonlySet<string> = new Set(['number', 'numbers', 'numero', 'numeros', 'num']);
const SIN_NUMBER_REACH = 3;
const asksSinWord = (words: readonly string[]): boolean => words.some((word, at) => word === 'sin' && (
  at === words.length - 1 || SIN_BEFORE.has(words[at - 1] ?? '') || SIN_AFTER.has(words[at + 1]) || /^[0-9]+$/.test(words[at + 1])
  || (at === 0 && !SPANISH_AFTER_SIN.has(words[1]))
  || words.slice(at + 1, at + 1 + SIN_NUMBER_REACH).some((after) => SIN_NUMBER_WORDS.has(after))
));
const SIN_ASKED_PHRASES: readonly RegExp[] = [
  /\bs i n\b/,
  /\bsocial ins(?:urance)?\b/,
  /\binsurance (?:number|no|num|#)/,
  // a social security number, not social security benefits or a foreign social security pension
  /\bsocial security (?:number|num\b|no\b|#)/,
  /\bassurance sociale\b/,
  /\bnumero d ?assurance\b/,
  /\bseguro social\b/,
  /\bseguridad social\b/,
  /\bbao hiem xa hoi\b/,
  // #1342 review: "N.A.S." and "S.I.N." typed with full stops, and "SI number" ("si no" is Spanish, so not "no")
  /\bn a s\b/,
  /\bsi (?:number|numbers|num|#)(?![a-z0-9])/,
  // #1365 (from #1366): "the 9 digit number", "nine-digit number": a SIN is the person's nine-digit number
  /\b(?:9|nine) ?digits?\b/,
];
// #1342 review: "SIN" typed with a digit or a sign for a letter ("s1n", "S1N", "5IN", "$IN"), and "sin" with a year or
// other number glued on ("sin2025"). A plain "sin" is judged by the rules above (it is also Spanish).
const SIN_LOOK_ALIKE = /^[s5$][i1!|]n$/;
const SIN_GLUED_NUMBER = /^sin[0-9]+$/;
// A SIN asked for by part: the last or first 3 or 4 digits, together with a word for the SIN ("the last 4 digits of
// her insurance"). "The last 4 digits of the account" and "the last 2 numbers" are other questions.
const SIN_PART: readonly RegExp[] = [
  /\b(?:last|first) (?:3|4|three|four) (?:digit|number)/,
  /\b(?:(?:[34]|trois|quatre) (?:derniers|premiers)|(?:derniers|premiers) (?:[34]|trois|quatre)) chiffres\b/,
  /\b(?:(?:ultimos|primeros) (?:[34]|tres|cuatro)|(?:[34]|tres|cuatro) (?:ultimos|primeros)) digitos\b/,
];
const SIN_PART_OF = /\b(?:sin|nas|ssn|insurance|assurance|seguro|social)\b/;
// Chinese, Japanese, Korean, Punjabi, Hindi, Farsi and Arabic names for it.
const SIN_ASKED_SCRIPTS = /社会保险号|社會保險號|社保号|社会保険番号|사회보험번호|사회보장번호|ਸੋਸ਼ਲ ਇੰਸ਼ੋਰੈਂਸ|सोशल इंश्योरेंस|बीमा संख्या|بیمه اجتماعی|التأمين الاجتماعي/;
// #1339: "SIN" in capitals as a whole word (no letter just before or after it) is always the number, never the Spanish
// "sin": "SIN el 2025" is asked for, while "single", "since", "basin" and "SINGLE" are other words.
const SIN_IN_CAPITALS = /(?<!\p{L})SIN(?!\p{L})/u;
// #1342: a question is read the way it looks on screen. Characters that show nothing (zero-width spaces and joiners,
// the soft hyphen, variation selectors, Hangul blank fillers) are taken out, so "S", a zero-width joiner and "IN" is
// "SIN"; and a Cyrillic or Greek letter that looks like a Latin one is that Latin letter, so a Cyrillic "\u0405" is an "S".
// Only for the SIN and business-number checks: the question itself is never changed.
const SHOWS_NOTHING = /[\p{Cf}\u034f\u115f\u1160\u3164\uffa0\ufe00-\ufe0f\u{e0100}-\u{e01ef}]/gu;
// Written as code points: each key looks just like the Latin letter it stands for.
const LOOK_ALIKES: Readonly<Record<string, string>> = {
  // Cyrillic capitals A B E S I I J K M H O P C T X Y Y Q W
  '\u0410': 'A', '\u0412': 'B', '\u0415': 'E', '\u0405': 'S', '\u0406': 'I', '\u04c0': 'I', '\u0408': 'J', '\u041a': 'K', '\u041c': 'M',
  '\u041d': 'H', '\u041e': 'O', '\u0420': 'P', '\u0421': 'C', '\u0422': 'T', '\u0425': 'X', '\u0423': 'Y', '\u04ae': 'Y', '\u051a': 'Q',
  '\u051c': 'W',
  // Cyrillic small a e s i l j o p c x y h d q w
  '\u0430': 'a', '\u0435': 'e', '\u0455': 's', '\u0456': 'i', '\u04cf': 'l', '\u0458': 'j', '\u043e': 'o', '\u0440': 'p', '\u0441': 'c',
  '\u0445': 'x', '\u0443': 'y', '\u04bb': 'h', '\u0501': 'd', '\u051b': 'q', '\u051d': 'w',
  // Greek capitals A B E Z H I K M N O P T Y X, and small o i v k p
  '\u0391': 'A', '\u0392': 'B', '\u0395': 'E', '\u0396': 'Z', '\u0397': 'H', '\u0399': 'I', '\u039a': 'K', '\u039c': 'M', '\u039d': 'N',
  '\u039f': 'O', '\u03a1': 'P', '\u03a4': 'T', '\u03a5': 'Y', '\u03a7': 'X', '\u03bf': 'o', '\u03b9': 'i', '\u03bd': 'v', '\u03ba': 'k',
  '\u03c1': 'p',
  // Latin small capitals I N S B, the dotless i and the click letter that looks like an I
  '\u026a': 'I', '\u0274': 'N', '\ua731': 'S', '\u0299': 'B', '\u0131': 'i', '\u01c0': 'I',
};
const LOOK_ALIKE = new RegExp(`[${Object.keys(LOOK_ALIKES).join('')}]`, 'gu');
export const asSeen = (asked: string): string =>
  asked.normalize('NFKC').replace(SHOWS_NOTHING, '').replace(LOOK_ALIKE, (letter) => LOOK_ALIKES[letter] ?? letter);
// Lower case, accents and other marks off, every other sign a space: the words the checks below read.
const plainWords = (seen: string): string => seen.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9#]+/g, ' ').trim();
export const asksForSin = (question: string): boolean => {
  const asked = asSeen(question);
  // The other scripts are also checked as typed: NFKC splits some of their letters (the Gurmukhi "sha").
  if ([question.replace(SHOWS_NOTHING, ''), asked].some((text) => SIN_ASKED_SCRIPTS.test(text)) || SIN_IN_CAPITALS.test(asked)) return true;
  const plain = plainWords(asked);
  if (plain === '') return false;
  const words = plain.split(' ');
  if (words.some((word) => SIN_ASKED_WORDS.has(word) || SIN_GLUED_NUMBER.test(word)) || asksSinWord(words)) return true;
  if (asked.split(/[\s,;:?()"'.]+/).some((token) => token.toLowerCase() !== 'sin' && SIN_LOOK_ALIKE.test(token.toLowerCase()))) return true;
  if (SIN_PART.some((pattern) => pattern.test(plain)) && SIN_PART_OF.test(plain)) return true;
  if (SIN_ASKED_PHRASES.some((pattern) => pattern.test(plain))) return true;
  // A field name typed as the question (social_ins_number, spouseSsn). A bare "sin" was judged above.
  return asked.trim().split(/\s+/).some((token) => token.replace(/[^A-Za-z]/g, '').toLowerCase() !== 'sin' && namesSin(token));
};

// #1342: a question that asks for a company's business number is answered only with BUSINESS_NUMBER_NEVER_GIVEN,
// before any read, the same way as a SIN question. "BN" counts only as a whole word ("ABN", "BNS" and "5bn" do not)
// and not after a number ("1.2 bn" is a billion). "Business income" is a line; "business number" (or no, #) is not.
export const BUSINESS_NUMBER_NEVER_GIVEN = 'A business number is never given in the chat.';
const BN_WORDS: ReadonlySet<string> = new Set(['bn', 'bn#']);
// #1342 review: a number or a number word before "bn" makes it a billion ("1.2 bn", "three bn")
const COUNT_WORDS: ReadonlySet<string> = new Set(['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'fifteen', 'twenty', 'thirty', 'forty', 'fifty', 'hundred', 'half', 'few', 'several', 'couple']);
const isCount = (word: string | undefined): boolean => word !== undefined && (/^[0-9]+$/.test(word) || COUNT_WORDS.has(word));
// #1342 review: "BN" with the number glued on ("BN123"), and a program account's reference (RT0001, 123RT0001, RC 0002)
const BN_GLUED = /^bn#?[0-9]+$/;
const PROGRAM_ACCOUNT = /(?:^|[^a-z])r[ctpz] ?0[0-9]{3}(?![0-9])/;
const BN_ASKED_PHRASES: readonly RegExp[] = [
  /\bbusiness (?:number|numbers|num|no|nr|#)(?![a-z0-9])/,
  /\b(?:gst|hst|qst|gst hst|payroll|program) (?:account )?(?:number|numbers|num|no|nr|#)(?![a-z0-9])/,
  // #1365 (from #1366): "payroll account" is the business number's payroll program account, with or without "number"
  /\bpayroll accounts?\b/,
  // #1381: a program account by its two letters ("RP account" is the payroll account, RT the GST/HST one)
  /\br[ctpz] (?:program )?accounts?\b/,
  /\bnumero d ?entreprise\b/,
  /\bnumero d ?identification d ?entreprise\b/,
];
export const asksForBusinessNumber = (question: string): boolean => {
  const asked = asSeen(question);
  const plain = plainWords(asked);
  if (plain === '') return false;
  const words = plain.split(' ');
  if (words.some((word, at) => (BN_WORDS.has(word) && !isCount(words[at - 1])) || BN_GLUED.test(word))) return true;
  // #1342 review: "B.N.", "B N" and "b/n": the two letters on their own, side by side
  if (words.some((word, at) => word === 'b' && words[at + 1] === 'n' && !isCount(words[at - 1]))) return true;
  if (PROGRAM_ACCOUNT.test(plain)) return true;
  if (BN_ASKED_PHRASES.some((pattern) => pattern.test(plain))) return true;
  // A field name typed as the question (business_number, businessNumber).
  return asked.trim().split(/\s+/).some((token) => BUSINESS_NUMBER.test(token));
};
// Words that would find a SIN field ("insurance", "social") without asking for a SIN outright: the other values
// they find are listed, the answer always says a SIN is never given, and never that no value is on file.
const SIN_FIELD = 't1.identification.social_insurance_number';
const SIN_TITLE = 'SIN social insurance number';

// A company's business number is not a value to give in the chat (the client page never reads it either).
const BUSINESS_NUMBER = /business_?number$/i;
// A value never read for the chat: a SIN, or a company's business number. Shared with the Check values page (#1296).
export const neverRead = (fieldName: string): boolean => namesSin(fieldName) || BUSINESS_NUMBER.test(fieldName);

// A stored value placed by what it is, before its value is read.
type Placed = {
  fact: RawRecord;
  factId: string;
  fieldName: string;
  family: string;
  line: string | null;
  name: string;
  taxYear: number | null;
  forYear?: number;
  document: string;
};

// Left out: a SIN, a copy another page prints, a turned-down value or document, another person's value (a spouse's,
// a dependant's) and a year printed for comparison on a later form.
const placeOf = (fact: RawRecord, documents: ReadonlyMap<string, RawRecord>, documentYears: ReadonlyMap<string, number>): Placed | undefined => {
  const fieldName = textOf(fact.fieldName);
  if (fieldName === '' || neverRead(fieldName) || supportingForm(fieldName) !== null) return undefined;
  if (textOf(fact.status) === 'REJECTED' || OTHER_PEOPLE.has(textOf(fact.subject))) return undefined;
  const document = documents.get(textOf(fact.extractedDocumentId));
  if (document !== undefined && textOf(document.status) === 'REJECTED') return undefined;
  const taxYear = taxYearOf(fact, documentYears);
  const own = yearOf(fact.valueYear);
  if (own !== undefined && taxYear !== undefined && own < taxYear) return undefined;
  const family = document === undefined ? '' : textOf(document.documentFamily);
  const { name, line } = titleOf(fieldName, family);
  return {
    fact,
    factId: textOf(fact.id),
    fieldName,
    family,
    line,
    name,
    taxYear: taxYear ?? null,
    ...(own !== undefined && taxYear !== undefined && own > taxYear ? { forYear: own } : {}),
    document: document === undefined ? 'Document not found' : documentLabel(family, yearOf(document.year)),
  };
};

// #1328 review: an address keeps its numbers. A unit, a house number and a street number often add up to 9 digits
// ("Unit 301, 1234 56 Ave SW"), so an address, street, postal or city field gets only the 3-3-3 check, as before #1322.
const ADDRESS_FIELD = /(?:^|[^a-z])(?:address|street|postal|city)/;
// The SIN-shaped check comes before the amount: "$123,456,789" would pass the mask.
const rowOf = (placed: Placed, value: RawRecord | undefined): ValueRow => {
  const stored = value === undefined ? '' : storedValue({ status: placed.fact.status, ...value });
  const address = ADDRESS_FIELD.test(snakeOf(placed.fieldName));
  const looksLikeSin = sinShaped(stored, { addressField: address });
  const cents = amountCents(stored);
  const shown = value === undefined ? 'not read' : looksLikeSin ? 'Hidden: looks like a SIN' : stored === '' ? 'blank' : cents !== null ? money(cents) : shorten(stored, MAX_TEXT);
  const state = looksLikeSin ? { status: 'held' as const, reason: 'HELD: the value looks like a SIN, so it is hidden.' } : judged(placed.fact, value);
  return {
    value: shown,
    line: placed.line,
    name: placed.name,
    taxYear: placed.taxYear,
    ...(placed.forYear === undefined ? {} : { forYear: placed.forYear }),
    document: placed.document,
    status: state.status,
    ...(state.reason === undefined ? {} : { reason: state.reason }),
  };
};

const lineNumber = (line: string | null): number => (line === null ? Number.MAX_SAFE_INTEGER : Number(line));
const byYearThenForm = (left: Placed, right: Placed): number =>
  (right.taxYear ?? 0) - (left.taxYear ?? 0)
  || familyRank(left.family) - familyRank(right.family)
  || left.document.localeCompare(right.document)
  || lineNumber(left.line) - lineNumber(right.line)
  || left.name.localeCompare(right.name);

// The whole answer has one deadline; once it passes no further page is asked for.
const withDeadline = async <T>(work: (open: () => boolean) => Promise<T>, deadlineMs: number): Promise<T | undefined> => {
  let open = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => {
      open = false;
      resolve(undefined);
    }, deadlineMs);
  });
  try {
    return await Promise.race([work(() => open), late]);
  } finally {
    clearTimeout(timer);
  }
};

const YEAR_TEXT = /^(19|20)[0-9]{2}$/;

export class AskError extends Error {}

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;
const listed = (items: readonly string[]): string =>
  items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;

// ---- #1324: the year asked ----

// "This year" and "last year" are counted from today's calendar year, and the answer always says which tax year that
// was, so the model never picks one quietly. English and French.
const NOT_WORD_BEFORE = '(?<![\\p{L}\\p{N}])';
const NOT_WORD_AFTER = '(?![\\p{L}\\p{N}])';
const RELATIVE_YEARS: ReadonlyArray<{ pattern: RegExp; back: number }> = [
  { pattern: new RegExp(`${NOT_WORD_BEFORE}(?:(?:this|current|cette)\\s+(?:tax\\s+)?(?:year|ann[ée]e)(?:['’]?s)?|l?['’]?\\s*ann[ée]e\\s+(?:en\\s+cours|courante))${NOT_WORD_AFTER}`, 'giu'), back: 0 },
  { pattern: new RegExp(`${NOT_WORD_BEFORE}(?:(?:last|previous|prior)\\s+(?:tax\\s+)?year(?:['’]?s)?|(?:l['’]?\\s*)?ann[ée]e\\s+(?:derni[èe]re|pr[ée]c[ée]dente|pass[ée]e))${NOT_WORD_AFTER}`, 'giu'), back: 1 },
  // #1381: "l'an dernier" and "l'an passé" are last year; "two years ago" ("il y a deux ans") the year before it
  { pattern: new RegExp(`${NOT_WORD_BEFORE}(?:(?:de|du)\\s+)?(?:l['’]?\\s*)?an\\s+(?:dernier|pass[ée])${NOT_WORD_AFTER}`, 'giu'), back: 1 },
  { pattern: new RegExp(`${NOT_WORD_BEFORE}(?:(?:two|2)\\s+(?:tax\\s+)?years?\\s+ago|il\\s+y\\s+a\\s+(?:deux|2)\\s+ans)${NOT_WORD_AFTER}`, 'giu'), back: 2 },
];
type RelativeSaid = { said: string; year: number };
const withRelativeYears = (text: string, now: Date): { text: string; said: RelativeSaid[] } => {
  const said: RelativeSaid[] = [];
  let result = text.normalize('NFC');
  for (const { pattern, back } of RELATIVE_YEARS) {
    const year = now.getFullYear() - back;
    result = result.replace(pattern, (phrase: string) => {
      said.push({ said: phrase.trim(), year });
      return ` ${year} `;
    });
  }
  return { text: said.length === 0 ? text : result.replace(/\s+/g, ' ').trim(), said };
};
const dayText = (date: Date): string => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

// ---- #1324: the words advisors use for a line ----

// French words for the lines said in English, so "revenu net", "REER" and "plafond" find what "net income", "RRSP"
// and "limit" find. Phrases first, then single words; French filler words are left out.
const FRENCH_PHRASES: ReadonlyArray<[RegExp, string]> = [
  // #1357: "revenu de location" and "revenus locatifs" are the rental income (line 12600), never a words search for
  // "location"
  [/\brevenus?\s+(?:de\s+location|locatifs?)\b/g, 'rental income'],
  [/\bsolde\s+(?:du|a\s+payer)\b/g, 'balance owing'],
  [/\bdroits?\s+de\s+cotisation\b/g, 'contribution room'],
  [/\bmontant\s+du\b/g, 'amount owing'],
  // #1342: "impôt à payer" is the T1's line 43500 (a company's line 770), never a words search for "tax" and "payer"
  [/\bimpots?\s+a\s+payer\b/g, 'tax payable'],
  // #1342 review: lines the T1 line book has (33099, 32300, 47600), the identification's marital status and the
  // Canada child benefit the T1 reader stores (t1.benefits.canada_child_benefit)
  [/\bfrais\s+medicaux\b/g, 'medical expenses'],
  [/\bfrais\s+de\s+scolarite\b/g, 'tuition'],
  [/\betat\s+civil\b/g, 'marital status'],
  [/\bacomptes?\s+provisionnels?\b/g, 'instalments'],
  [/\ballocation\s+canadienne\s+(?:pour\s+|aux\s+)?enfants\b/g, 'canada child benefit'],
];
const FRENCH_WORDS: Readonly<Record<string, string>> = {
  reer: 'rrsp', celi: 'tfsa', celiapp: 'fhsa', plafond: 'limit', plafonds: 'limit', revenu: 'income', revenus: 'income',
  imposable: 'taxable', remboursement: 'refund', emploi: 'employment', salaire: 'salary', salaires: 'salary', solde: 'balance',
  impot: 'tax', impots: 'tax', paye: 'paid', payes: 'paid', cotisation: 'contribution', cotisations: 'contribution',
  tout: 'all', tous: 'all', toutes: 'all', toute: 'all',
  // #1342 review: the Canada and Quebec pension plans
  rpc: 'cpp', rrq: 'qpp',
  // #1342 review: the GST/HST credit the T1 reader stores (t1.benefits.gst_hst_credit): "crédit TPS"
  tps: 'gst', tvh: 'hst',
};
// Dropped only when the words are French, so an English "or" still joins "refund or balance owing" as before.
const FRENCH_FILLER: ReadonlySet<string> = new Set(['de', 'du', 'des', 'la', 'le', 'les', 'l', 'd', 'au', 'aux', 'pour', 'sur', 'et', 'ou', 'quel', 'quelle', 'est', 'son', 'sa', 'ses', 'mon', 'ma', 'mes']);
const plainText = (text: string): string => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/['’]/g, ' ');
export const inEnglish = (text: string): string => {
  let plain = plainText(text);
  // #1342 review: a French phrase makes the words French too ("frais médicaux de Wei")
  let phrased = false;
  for (const [pattern, english] of FRENCH_PHRASES) {
    plain = plain.replace(pattern, () => {
      phrased = true;
      return english;
    });
  }
  const tokens = plain.split(/[^a-z0-9]+/).filter((token) => token !== '');
  // Own keys only: "constructor" or "toString" is a word, never the object's built-in function (#1333 review).
  const french = phrased || tokens.some((token) => Object.hasOwn(FRENCH_WORDS, token));
  return tokens
    .filter((token) => !french || !FRENCH_FILLER.has(token))
    .map((token) => (Object.hasOwn(FRENCH_WORDS, token) ? FRENCH_WORDS[token] : token))
    .join(' ');
};

// The words that mean no line filter at all.
export const EVERYTHING: ReadonlySet<string> = new Set(['all', 'everything', 'every', 'anything', 'any', 'file', 'stored']);

// ---- #1342 review: the words of a question that name a value ----

// Words that ask politely or point at someone, and name no value ("net income please", "whats the total income").
// Checked after the plural is taken off ("thanks" is "thank", "whats" is "what").
const FILLER: ReadonlySet<string> = new Set(['please', 'pls', 'plz', 'thank', 'thx', 'kindly', 'what', 'can', 'could', 'would',
  'you', 'we', 'us', 'need', 'want', 'know', 'find', 'see', 'look', 'up', 'lookup', 'pull', 'he', 'she', 'him', 'they', 'them', 'it',
  'its', 'just', 'also', 'again', 'now', 'hi', 'hello', 'hey', 'there', 'here',
  // #1342 review: "net income figure" (amount and value are never a value's word either: field-words.ts STOP_WORDS)
  'figure', 'amount', 'value',
  // #1365: "what does the NOA say for net income" asks for net income on the notice
  'say',
  // and the French polite words
  'merci', 'svp']);
// A document's name says where a value is printed, not which value: "T1 net income" and "the balance owing on the
// notice" ask for the line, and each row says its document. Kept when nothing else is asked ("T1" alone lists the T1).
const DOCUMENT_WORDS: ReadonlySet<string> = new Set(['t1', 't2', 'noa', 'notice', 'assessment', 'reassessment', 'return', 'form', 'document', 'doc']);
// One word for words that mean the same line ("how much does she owe" is what she owes, line 48500).
const SAME_AS: Readonly<Record<string, string>> = { owe: 'owing', owed: 'owing', installment: 'instalment' };
// Short names said for a value the readers store under its full name.
const SHORT_NAMES: ReadonlyArray<[RegExp, string]> = [[/\bccb\b/g, 'canada child benefit']];
// Filler words to a words search, but a line's name needs them: "tax paid" is line 43700, "tax" alone line 43500, and
// "tax year" no line at all.
const KEPT_FOR_LINES: ReadonlySet<string> = new Set(['paid', 'deducted', 'year']);
// The words before a client's name that say it is a name ("net income for Wei", "the income of Wei").
const NAME_BEFORE: ReadonlySet<string> = new Set(['for', 'of']);
// #1342 review: the French ones ("revenu net de Rental", "pour Wei") are read as "of" before the French filler words
// are dropped, so they still say the next word is the name.
const FRENCH_NAME_BEFORE = /\b(?:de|du|d|pour)\s+([a-z0-9]+)/g;
const NO_NAMES: ReadonlySet<string> = new Set();
// keyWords: the words a line's name is matched on; words: the words a stored value is looked for by.
// all: every word, a document's name too ("tax return" is the whole T1, not line 43500).
export type AskedWords = { keyWords: string[]; words: string[]; all?: string[] };
const tokenWord = (token: string): string | undefined => {
  if (KEPT_FOR_LINES.has(token)) return token;
  const [word] = askedWords(token);
  if (word === undefined) return undefined;
  const same = Object.hasOwn(SAME_AS, word) ? SAME_AS[word] : word;
  return FILLER.has(same) ? undefined : same;
};
// The client's own name is not a line: "net income for Wei", "Wei's net income" and "Wei Chen net income" ask for net
// income. A name word that is also a line's word (a client named Rental) is kept, unless it reads as the name: before
// "'s", after "for" or "of" (French "de" or "pour"), or beside another word of the name. allNames: every name word is
// left out, for "net income Rental" (the caller uses it only when that makes a line and keeping the name does not).
export const wordsAsked = (text: string, names: ReadonlySet<string> = NO_NAMES, allNames = false): AskedWords => {
  const named = names.size === 0 ? text : plainText(text).replace(FRENCH_NAME_BEFORE, (whole: string, word: string) => (names.has(stem(word)) ? `of ${word}` : whole));
  let english = inEnglish(named);
  for (const [pattern, words] of SHORT_NAMES) english = english.replace(pattern, words);
  const tokens = english.split(' ').filter((token) => token !== '');
  // #1357: a name word that is also a line's word, said again within the name ("Rental rental income", "Rental Kim
  // rental income" for a client named Rental Kim): the first time it is the name, the second time the line's word.
  // Exactly one of them is left out. A name word that is no line's word ("Lee Lee") stays the name both times.
  const nameAt: boolean[] = [];
  const nameBeforeItsLineWord = new Set<number>();
  let inName = new Map<string, number>();
  for (const token of tokens) {
    const word = stem(token);
    const first = inName.get(word);
    if (!names.has(word)) inName = new Map();
    else if (first !== undefined && known().exact.has(word)) {
      nameBeforeItsLineWord.add(first);
      inName = new Map();
      nameAt.push(false);
      continue;
    } else inName.set(word, nameAt.length);
    nameAt.push(names.has(word));
  }
  const isName = (at: number): boolean => at >= 0 && at < tokens.length && nameAt[at];
  // allNames: only a name at either end ("net income Rental", "Rental net income"), never one inside the words ("net
  // rental income" is a value's name)
  const atEnd = (at: number): boolean => tokens.slice(0, at).every((_, before) => isName(before)) || tokens.slice(at + 1).every((_, after) => isName(at + 1 + after));
  const kept = tokens.filter((token, at) => !isName(at)
    || (!nameBeforeItsLineWord.has(at) && !(allNames && atEnd(at)) && known().exact.has(stem(token)) && tokens[at + 1] !== 's' && !NAME_BEFORE.has(tokens[at - 1] ?? '') && !isName(at - 1) && !isName(at + 1)));
  const all = kept.flatMap((token) => tokenWord(token) ?? []);
  const notDocument = all.filter((word) => !DOCUMENT_WORDS.has(word));
  const keyWords = notDocument.some((word) => !KEPT_FOR_LINES.has(word)) ? notDocument : all;
  return { keyWords, words: keyWords.filter((word) => !KEPT_FOR_LINES.has(word)), all };
};
// The words of a client's name, as wordsAsked compares them.
const nameWords = (...names: readonly string[]): Set<string> =>
  new Set(names.flatMap((name) => plainText(name).split(/[^a-z0-9]+/)).filter((word) => word.length > 1).map(stem));

// A line said the way advisors say it, for a person (T1 and notice) and for a company (T2 schedule 50). Matched on the
// whole of the asked words in any order, so "net income" is line 23600 while "net rental income" stays a words search.
// #1365: orElse: the nearby line shown when the line asked has no value (it is read with it); note: said with the rows.
type LineAlias = { said: readonly string[]; codes: readonly string[]; fields?: readonly string[]; orElse?: readonly string[]; note?: string };
// The notice reader stores a row with no code as noa.row_ and its printed words (noa-rows.ts): the summary's "Balance
// due" (summary.balance_due) and the account summary's "Amount due:" (account_summary.amount_due).
const NOA_BALANCE_DUE = 'noa.row_balance_due';
const NOA_AMOUNT_DUE = 'noa.row_amount_due';
const PERSON_LINES: readonly LineAlias[] = [
  { said: ['total income'], codes: ['15000'] },
  { said: ['net income'], codes: ['23600'] },
  { said: ['taxable income'], codes: ['26000'] },
  { said: ['tax', 'taxes', 'tax payable', 'total tax payable', 'total payable', 'total tax', 'income tax', 'income tax payable'], codes: ['43500'] },
  // #1342 review: the tax paid is the tax taken off the slips, line 43700, never the tax payable. #1365: when
  // line 43700 has no value, the total payable (43500) is shown beside the note that says so.
  { said: ['tax paid', 'taxes paid', 'income tax paid', 'tax deducted', 'income tax deducted', 'total income tax deducted', 'tax withheld', 'income tax withheld'], codes: ['43700'], orElse: ['43500'] },
  { said: ['instalments', 'tax instalments', 'instalments paid', 'tax paid by instalments'], codes: ['47600'] },
  { said: ['refund', 'tax refund', 'income tax refund'], codes: ['48400'], fields: ['noa.refund'] },
  // #1339: the notice's "Balance due" and "Amount due:" rows (extract/codes/noa-rows.json) have no line code
  { said: ['balance owing', 'balance due', 'balance owed', 'amount owing', 'amount due', 'owing'], codes: ['48500'], fields: [NOA_BALANCE_DUE, NOA_AMOUNT_DUE] },
  { said: ['refund or balance owing', 'refund or balance due', 'refund or balance', 'refund or amount owing'], codes: ['48400', '48500'], fields: ['noa.refund', NOA_BALANCE_DUE, NOA_AMOUNT_DUE] },
  { said: ['t4', 't4 income', 't4 employment income', 'employment income', 'employment', 'salary', 'wages', 'salary and wages'], codes: ['10100'] },
  // never "rrsp deducted": it is no line's name, so it is a bare "RRSP", which finds every RRSP value
  { said: ['rrsp deduction'], codes: ['20800'] },
];
export const COMPANY_TAX_PAID = 'A T2 shows the tax payable (line 770), not the tax paid: these rows are the tax payable. Tell the advisor.';
const COMPANY_LINES: readonly LineAlias[] = [
  { said: ['net income', 'net income or loss'], codes: ['300'] },
  { said: ['taxable income'], codes: ['360'] },
  { said: ['tax', 'taxes', 'tax payable', 'total tax payable', 'total payable', 'total tax', 'income tax', 'income tax payable'], codes: ['770'] },
  // #1365: a T2 shows the tax payable, never the tax paid, and the answer says so
  { said: ['tax paid', 'taxes paid', 'income tax paid'], codes: ['770'], note: COMPANY_TAX_PAID },
];
// #1342 review: a document's name alone asks for the whole document: "tax return" is every value of the T1 (a
// company's T2), never line 43500, and "notice of assessment" every value of the notice. Each row says its document.
// #1357: "reassessment" is the notice too, read as the latest notice on file (latest). Asked for a company, "T1" lists its
// T2 with a note (note), and a notice is never on file for a company: WealFlow reads notices for people only (none: no
// rows, only the note).
type WholeDocument = { said: readonly string[]; family: string; note?: string; latest?: true; none?: true };
const T1_ASKED = ['t1', 't1 return', 't1 tax return', 'personal tax return', 'personal return'];
const NOTICE_ASKED = ['notice', 'notice of assessment', 'assessment', 'noa', 'assessment notice', 'tax assessment'];
const REASSESSMENT_ASKED = ['reassessment', 'notice of reassessment', 'reassessment notice', 'tax reassessment'];
export const T1_FOR_COMPANY = 'T1 is for people; this client files a T2, so its T2 return is listed instead.';
// The CRA does send a company a notice of assessment; WealFlow only reads people's.
export const NO_COMPANY_NOTICE = 'WealFlow reads notices of assessment for people only, so none is on file for this company. Ask for its T2 instead.';
export const REASSESSMENT_READ = 'A reassessment is read as the latest notice on file';
const WHOLE_DOCUMENTS: Readonly<Record<ClientKind, readonly WholeDocument[]>> = {
  person: [
    { said: ['return', 'tax return', 'income tax return', ...T1_ASKED], family: 'T1' },
    { said: NOTICE_ASKED, family: 'NOA' },
    { said: REASSESSMENT_ASKED, family: 'NOA', latest: true },
  ],
  company: [
    { said: ['return', 'tax return', 'income tax return', 't2', 't2 return', 'corporate tax return', 'corporate return'], family: 'T2' },
    { said: T1_ASKED, family: 'T2', note: T1_FOR_COMPANY },
    { said: [...NOTICE_ASKED, ...REASSESSMENT_ASKED], family: 'NOA', note: NO_COMPANY_NOTICE, none: true },
  ],
};
const wholeDocumentsBy = (documents: readonly WholeDocument[]): Map<string, WholeDocument> =>
  new Map(documents.flatMap((document) => document.said.map((one): [string, WholeDocument] => [wordsKey(wordsAsked(one).all ?? []), document])));
const WHOLE_DOCUMENT_BY_KIND: Readonly<Record<ClientKind, Map<string, WholeDocument>>> = {
  person: wholeDocumentsBy(WHOLE_DOCUMENTS.person),
  company: wholeDocumentsBy(WHOLE_DOCUMENTS.company),
};
const wholeDocumentOf = (kind: ClientKind, asked: AskedWords): WholeDocument | undefined => WHOLE_DOCUMENT_BY_KIND[kind].get(wordsKey(asked.all ?? []));
const WHOLE_DOCUMENT_NAMES: Readonly<Record<string, string>> = { T1: 'T1 return', NOA: 'notice of assessment', T2: 'T2 return' };
// #1342 review: a document's name left out of the words ("T1 net income") does not narrow the rows to that document.
const documentDropped = (asked: AskedWords): boolean => (asked.all ?? []).some((word) => DOCUMENT_WORDS.has(word) && !asked.keyWords.includes(word));
export const EVERY_DOCUMENT = 'Rows come from every document on file; each row names its document.';
// #1342 review: words that name no line, though a line's words are in them: the tax year is when, not what.
const NOT_LINES: ReadonlySet<string> = new Set(['tax year', 'taxation year', 'fiscal year', 'year end', 'tax year end'].map((said) => wordsKey(wordsAsked(said).keyWords)));
function wordsKey(words: readonly string[]): string {
  return [...new Set(words)].sort().join(' ');
}
// Two names that come to the same words would make one of them mean the other's line: refused when the file loads.
const aliasMap = (aliases: readonly LineAlias[]): Map<string, LineTarget> => {
  const map = new Map<string, LineTarget>();
  for (const alias of aliases) {
    for (const said of alias.said) {
      const key = wordsKey(wordsAsked(said).keyWords);
      const before = map.get(key);
      if (key === '' || NOT_LINES.has(key) || (before !== undefined && before.codes.join() !== alias.codes.join())) throw new Error(`line alias "${said}" clashes`);
      map.set(key, { codes: alias.codes, fields: alias.fields ?? [], ...(alias.orElse === undefined ? {} : { orElse: alias.orElse }), ...(alias.note === undefined ? {} : { note: alias.note }) });
    }
  }
  return map;
};
const LINES_BY_KIND: Readonly<Record<ClientKind, Map<string, LineTarget>>> = { person: aliasMap(PERSON_LINES), company: aliasMap(COMPANY_LINES) };
// A line's name, on the words as said ("tax paid") or, when that is no line, without the words only a line's name needs
// ("net income for the year").
const lineByName = (kind: ClientKind, asked: AskedWords): LineTarget | undefined => {
  const key = wordsKey(asked.keyWords);
  if (NOT_LINES.has(key)) return undefined;
  return LINES_BY_KIND[kind].get(key) ?? LINES_BY_KIND[kind].get(wordsKey(asked.words));
};

// ---- #1342: words it did not understand ----

// Every word a stored value can answer to: the CRA's T1 line book (names and meanings), the notice's rows, the T2's
// own words, the financial statements' GIFI names, the key figures, the advisors' names for lines, and the short names
// and identification words the readers store. Built once, on first use. A word asked that is none of these, and none
// of the client's own stored values' words, was not understood: the answer says so, never that the value is not on file.
const READER_WORDS = [
  'rrsp', 'fhsa', 'tfsa', 'rrif', 'resp', 'rdsp', 'cpp', 'qpp', 'ei', 't4', 't4a', 't5', 't3', 't5008', 'slip', 'slips', 'room', 'limit',
  'participation', 'notice', 'assessment', 'noa', 't1', 't2', 'return', 'schedule', 'name', 'address', 'phone', 'email', 'birth',
  'date', 'marital', 'status', 'province', 'city', 'postal', 'code', 'street', 'country', 'language', 'residence', 'year', 'end',
  'instalment', 'canada', 'child', 'benefit',
];
// #1365: the T2's own words (every word of its lines' long texts: "make", "sch", "said") are a company's only. Asked
// for a person they were taken as understood, so "what did he make" said "not on file" instead of "I did not
// understand". known() with no kind is every word, for telling a client's name from a line's word.
const knownWords = new Map<ClientKind | 'any', { exact: Set<string> }>();
const wordsOf = (text: string): string[] => text.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word !== '').map(stem);
function known(kind?: ClientKind): { exact: Set<string> } {
  const key = kind ?? 'any';
  const before = knownWords.get(key);
  if (before !== undefined) return before;
  const texts: string[] = [
    ...csvRows(T1_BOOK_FILE.csv).flatMap((row) => [row.official_name ?? '', row.meaning ?? '']),
    ...csvRows(NOA_ROWS_FILE.csv).flatMap((row) => [row.row_id ?? '', row.official_name ?? '', row.meaning ?? '']),
    ...csvRows(GIFI_FILE.csv).map((row) => row.label ?? ''),
    ...(kind === 'person' ? [] : csvRows(T2_WORDS_FILE.csv).map((row) => row.words ?? '')),
    ...KEY_FIGURES.flatMap((family) => [family.title, ...family.figures.flatMap((figure) => [figure.name, figure.field ?? '', figure.fieldStart ?? ''])]),
    ...[...PERSON_LINES, ...COMPANY_LINES].flatMap((alias) => alias.said),
    ...Object.values(FRENCH_WORDS),
    ...EVERYTHING,
    ...READER_WORDS,
  ];
  const made = { exact: new Set(texts.flatMap(wordsOf)) };
  knownWords.set(key, made);
  return made;
}
// #1357: a line code that is a real line: for a person a T1 line in the CRA's line book (a three-digit number is its
// old number: 150 is 15000), for a company a line on the T2's own page. Any other number typed is never read as a line,
// and never said back (strayNumbersOut): it may be part of a SIN or another private number.
const T1_CODES: ReadonlySet<string> = new Set(csvRows(T1_BOOK_FILE.csv).map((row) => row.code ?? ''));
const T2_CODES: ReadonlySet<string> = new Set(csvRows(T2_LINES_FILE.csv).filter((row) => row.schedule === 'T2').map((row) => row.line ?? ''));
const realCode = (kind: ClientKind, code: string): boolean => (kind === 'person'
  ? (/^[0-9]{5}$/.test(code) && T1_CODES.has(code)) || (/^[0-9]{3}$/.test(code) && T1_CODES.has(`${code}00`))
  : /^[0-9]{3}$/.test(code) && T2_CODES.has(code));
export const A_NUMBER = '[a number]';
// #1357 review: the names of forms and schedules the code and the readers know, so a number that is part of one
// ("T2125", "T5008", "RC62", "Schedule 141") is said back: the T1 line book (the forms each line prints on, its
// formulas, meanings and notes), the T2 lines' labels and schedules, the notice's rows, the T1 package's page kinds and
// the readers' short names. A name is letters (1 to 4), digits, then up to 6 letters ("t4rsp").
const FORM_NAME = /(?<![a-z0-9])[a-z]{1,4}[0-9]{1,5}[a-z]{0,6}(?![a-z0-9])/g;
const SCHEDULE_WORD = /(?:^|[^\p{L}\p{N}])(?:schedules?|sch|annexe)\.?\s*(?:no\.?\s*|#\s*)?$/iu;
// #1365: a slip's box number (1 to 3 digits) right after "box" is said back, within the cap, so "box 14" reads as asked.
const BOX_WORD = /(?:^|[^\p{L}\p{N}])box(?:es)?\s*(?:no\.?\s*|#\s*)?$/iu;
let formNames: { forms: ReadonlySet<string>; schedules: ReadonlySet<string> } | undefined;
function knownForms(): { forms: ReadonlySet<string>; schedules: ReadonlySet<string> } {
  if (formNames !== undefined) return formNames;
  const t2Lines = csvRows(T2_LINES_FILE.csv);
  const texts = [
    ...csvRows(T1_BOOK_FILE.csv).flatMap((row) => Object.values(row)),
    ...t2Lines.map((row) => row.label ?? ''),
    ...csvRows(NOA_ROWS_FILE.csv).flatMap((row) => Object.values(row)),
    ...T1_PAGE_KINDS.kinds.map((kind) => kind.kind),
    ...READER_WORDS,
  ].map((text) => (text ?? '').toLowerCase());
  const schedules = new Set(t2Lines.map((row) => row.schedule ?? '').filter((schedule) => /^[0-9]+$/.test(schedule)));
  for (const text of texts) for (const [, number] of text.matchAll(/schedule\s+([0-9]+)/g)) schedules.add(number);
  formNames = { forms: new Set(texts.flatMap((text) => text.match(FORM_NAME) ?? [])), schedules };
  return formNames;
}
// #1357 review: a decimal digit in any script is read as its plain digit before anything else ("１５０００" full-width,
// Arabic-Indic, Devanagari), so a SIN in any digits is masked and noted like a plain one, and a line code or a year in
// any digits is read. Round 2: a sign is folded only when NFKC makes it exactly one plain digit (full-width, a
// superscript, "①"), or when it is a decimal digit of another script (its value: Unicode keeps decimal digits in whole
// 0 to 9 blocks, back to back, so a digit's place in its run of digits gives its value). A sign that NFKC makes into
// more than one character ("⑳" is "20", "⑴" is "(1)") or leaves alone ("❶") is never read as digits.
const DECIMAL_DIGIT = /^\p{Nd}$/u;
const digitValue = (digit: string): string => {
  const point = digit.codePointAt(0) ?? 0;
  let start = point;
  while (start > 0 && DECIMAL_DIGIT.test(String.fromCodePoint(start - 1))) start -= 1;
  return String((point - start) % 10);
};
export const plainDigits = (text: string): string => text.replace(/\p{N}/gu, (sign: string) => {
  if (/^[0-9]$/.test(sign)) return sign;
  const folded = sign.normalize('NFKC');
  if (/^[0-9]$/.test(folded)) return folded;
  return DECIMAL_DIGIT.test(sign) ? digitValue(sign) : sign;
});
// #1357 review round 2: invisible signs (zero-width space and joiner, word joiner, soft hyphen) are taken out of the
// words said back, and so is a joining mark (an accent, a variation selector) beside a number, before the SIN mask and
// the number rule: none of them can split a SIN into pieces the rules do not see.
export const withoutInvisible = (text: string): string => text.replace(/\p{Cf}+/gu, '').replace(/(?<=\p{N})\p{M}+|\p{M}+(?=\p{N})/gu, '');
// The advisor's words said back, one word at a time (round 2: words are split at spaces, punctuation and signs). A word
// with any number sign in it, of any length and in any script, is said as "[a number]", unless it is exactly:
// - a year (1900 to 2099) the read used (one of the years asked),
// - a line code the read used (a line it looked up, or a T1 code a company's note names),
// - a form's name the code knows ("T2125", "RC62", "BC428"), or
// - a schedule the code knows, written without leading zeros, right after "schedule", "sch" or "annexe".
// - #1365: a slip box of 1 to 3 digits, without leading zeros, right after "box".
// #1357 review round 3: a word the read used comes back in the notes and rows anyway (the line read, the tax years
// used), so it is always said back and never counted. Every other word with a number sign counts, kept or said as
// "[a number]": when those words hold 8 number signs or more together, none of them is said back. 8 digits of a SIN
// are the whole SIN, as its last digit is a check digit. A year shape or a line code the read did not use is never said
// back: no year filter used the year ("1987" is no year asked), and no line was looked up by the code (a code that went
// to a words search, or one the read left out). So the echo keeps only the numbers the read used, plus form names and
// schedule numbers within the cap.
// Before round 1, a run touching a letter was left as typed; before round 2, pieces of one or two digits could rebuild
// a SIN; before round 3, only the words kept were counted (8 digits came back), and lines and years the read used
// counted too ("line 15000 for Wei 2024" came back as "line [a number] for Wei [a number]").
// Known limits (#1363 wording): the cap counts only the words the read did not use, so the form names and schedule
// numbers it keeps (up to 7 digits) come back beside the years and lines the read used. Together they can hold 9
// digits or more, a whole SIN's length, said back in place, in the order typed ("T2125 and T776 2024" is 11 digits).
// A piece that really is a line code, a year or a known form name cannot be told apart from what the advisor meant.
// #1363: a symbol that is no number sign but whose NFKC form holds one (the CJK telegraph symbols for an hour, a day
// or a month, "㍙" is "1点", "㏠" is "1日", "㋀" is "1月"; the square units, "㎟" is "mm2") shows digits all the same.
// It is part of a word and counts as a number sign, so it is never said back and its digits count toward the cap. The
// list is read from Unicode itself (every code point, once, on first use), never typed by hand.
let digitSymbols: string | undefined;
export const digitSymbolClass = (): string => {
  if (digitSymbols !== undefined) return digitSymbols;
  let found = '';
  for (let point = 0; point <= 0x10ffff; point += 1) {
    if (point >= 0xd800 && point <= 0xdfff) continue;
    const sign = String.fromCodePoint(point);
    if (!/\p{N}/u.test(sign) && /\p{N}/u.test(sign.normalize('NFKC'))) found += `\\u{${point.toString(16)}}`;
  }
  digitSymbols = found;
  return found;
};
let wordPatterns: { word: RegExp; number: RegExp; symbol: RegExp } | undefined;
const wordPattern = (): { word: RegExp; number: RegExp; symbol: RegExp } => {
  wordPatterns ??= {
    word: new RegExp(`[\\p{L}\\p{M}\\p{N}${digitSymbolClass()}]+`, 'gu'),
    number: new RegExp(`[\\p{N}${digitSymbolClass()}]`, 'u'),
    symbol: new RegExp(`[${digitSymbolClass()}]`, 'gu'),
  };
  return wordPatterns;
};
// The number signs in a word (its digits read as plain ones first), a digit symbol's own digits included ("㏾" is
// "31日": two). #1373: a number sign that NFKC makes into two digits or more counts as that many ("⑳" is "20", "⒇" is
// "(20)": two each), like a symbol; any other number sign counts as one.
const numberSigns = (plain: string): number =>
  (plain.replace(wordPattern().symbol, (symbol) => symbol.normalize('NFKC')).match(/\p{N}/gu) ?? [])
    .reduce((count, sign) => count + Math.max(1, (sign.normalize('NFKC').match(/\p{N}/gu) ?? []).length), 0);
export const MAX_UNUSED_DIGITS = 7;
const numberWords = (text: string): RegExpMatchArray[] => [...text.matchAll(wordPattern().word)].filter((match) => wordPattern().number.test(match[0]));
// #1365: "FY2025" is the year 2025 typed with FY before it
const usedBy = (plain: string, used: (digits: string) => boolean): boolean =>
  (/^[0-9]+$/.test(plain) && used(plain)) || (/^fy[0-9]{4}$/.test(plain) && used(plain.slice(2)));
const NONE_USED = (): boolean => false;
// The number signs in the words the read did not use, kept or not.
export const unusedDigits = (text: string, used: (digits: string) => boolean = NONE_USED): number =>
  numberWords(text).reduce((count, match) => {
    const plain = plainDigits(match[0]).toLowerCase();
    return usedBy(plain, used) ? count : count + numberSigns(plain);
  }, 0);
export const strayNumbersOut = (text: string, used: (digits: string) => boolean = NONE_USED,
  capped = unusedDigits(text, used) > MAX_UNUSED_DIGITS): string => {
  let out = '';
  let from = 0;
  for (const match of numberWords(text)) {
    const at = match.index ?? 0;
    const plain = plainDigits(match[0]).toLowerCase();
    const keep = usedBy(plain, used) || (!capped && (/^[0-9]+$/.test(plain)
      ? (SCHEDULE_WORD.test(text.slice(0, at)) && /^[1-9][0-9]*$/.test(plain) && knownForms().schedules.has(plain))
        || (BOX_WORD.test(text.slice(0, at)) && /^[1-9][0-9]{0,2}$/.test(plain))
      : knownForms().forms.has(plain)));
    out += text.slice(from, at) + (keep ? match[0] : A_NUMBER);
    from = at + match[0].length;
  }
  return out + text.slice(from);
};
// A word is understood when it is a known word, a line code, or one of the client's own stored values' words or the
// start of one (4 letters or more, as a words search matches). #1342 review: the start of a known word is not enough
// ("nett" starts "netting"): such a word found nothing, so it was not understood.
// #1357: a number is understood only when it is a real line (realCode) or one of this client's stored values names it.
const understood = (kind: ClientKind, word: string, own: ReadonlySet<string>): boolean => {
  if (realCode(kind, word)) return true;
  if (known(kind).exact.has(word) || own.has(word)) return true;
  return word.length >= 4 && !/^[0-9]+$/.test(word) && [...own].some((one) => one.startsWith(word));
};
// Words for a spouse: their values are on their own client, never this one's. Only said when the other words find a
// value this client has ("spouse income"): "spouse amount" is this client's own line 30300, and a child's or a
// dependant's words name this client's own lines too (child care, the amount for an eligible dependant).
export const SPOUSE_WORDS: ReadonlySet<string> = new Set(['spouse', 'partner', 'wife', 'husband', 'conjoint', 'conjointe', 'epoux', 'epouse'].map(stem));
// Words for a value's review state: every answer gives each row's state already.
const STATE_WORDS: ReadonlySet<string> = new Set(['unsure', 'unchecked', 'checked', 'held', 'hold', 'pending', 'approved', 'waiting', 'review', 'reviewed', 'verified', 'unverified'].map(stem));
const CAN_LOOK_UP: Readonly<Record<ClientKind, string>> = {
  person: 'a line code (15000, or the old 150) or a line\'s name (net income, taxable income, tax payable, refund or balance owing, T4, RRSP limit), or everything',
  company: 'a T2 line code (300) or a line\'s name (net income, taxable income, tax payable), or everything',
};
// At most this many words not understood are named, each cut short. #1342 review: a word with a digit in it is never
// named (it may be part of a SIN typed with letters between its groups): "a number" is said instead.
const MAX_NAMED_WORDS = 3;
const MAX_NAMED_WORD = 20;
// What to say when nothing was found and the words were not all understood; undefined when they were.
export const notUnderstoodNote = (kind: ClientKind, shown: string, words: readonly string[], own: ReadonlySet<string>, spouseAsked: boolean): string | undefined => {
  const others = spouseAsked ? words.filter((word) => SPOUSE_WORDS.has(word)) : [];
  const states = words.filter((word) => STATE_WORDS.has(word));
  // #1357 review: "next" names a time, not a value ("next income", "next year income"): with nothing found it was not
  // understood, never "not on file". Not with the words of a value a notice holds for the year after ("RRSP limit
  // next year"): that is a value, so "not on file" stays true for a client with none.
  const nextNamesNoValue = words.includes(NEXT) && !namesNextYearValue(words);
  const unknown = [...new Set(words.filter((word) => (!understood(kind, word, own) || (word === NEXT && nextNamesNoValue)) && !STATE_WORDS.has(word)))];
  if (others.length === 0 && states.length === 0 && unknown.length === 0) return undefined;
  const letters = unknown.filter((word) => /^[a-z]+$/.test(word)).slice(0, MAX_NAMED_WORDS).map((word) => `"${shorten(word, MAX_NAMED_WORD)}"`);
  const named = [...letters, ...(unknown.some((word) => /[0-9]/.test(word)) ? ['a number'] : [])];
  const one = named.length === 1 ? (letters.length === 1 ? `the word ${named[0]}` : named[0]) : `words such as ${listed(named)}`;
  const which = named.length > 0 && unknown.length < new Set(words).size ? ` (${one})` : '';
  const why = [
    others.length > 0 ? ' Values here are this client\'s own: for a spouse\'s, ask with the spouse\'s name.' : '',
    states.length > 0 ? ' Each row already says checked, unsure or held: ask for everything to see them.' : '',
  ].join('');
  // The whole note is masked again, so no part of it can carry a SIN.
  // #1357: words that are only numbers no line has are not said back at all
  const onlyNumbers = words.length > 0 && words.every((word) => /^[0-9]+$/.test(word)) && !/[0-9]/.test(shown.replaceAll(A_NUMBER, ''));
  const what = onlyNumbers ? `the number${words.length === 1 ? '' : 's'} asked: no line has ${words.length === 1 ? 'that code' : 'those codes'}` : `"${shown}"${which}`;
  return maskSin(`I did not understand ${what}.${why} I can look up ${CAN_LOOK_UP[kind]}. Ask the advisor what they meant; never say it is not on file.`);
};

// The line asked: a line code, an old three-digit T1 code (150 is 15000; a company's T2 lines have three digits), or an
// advisor's name for a line. undefined: a words search. Only the field that is that line answers (a name or a
// three-digit code); a typed five-digit code (loose) also finds a field that only names the code.
type LineAsked = { target: LineTarget; read?: string; loose: readonly string[] };
const lineName = (kind: ClientKind, code: string): string =>
  kind === 'person' ? titleOf(`t1.line_${code}`, 'T1').name : titleOf(`t2_schedule_50.t2_line_${code}`, 'T2').name;
const readOf = (kind: ClientKind, target: LineTarget): string => listed(target.codes.map((code) => `line ${code} (${lineName(kind, code)})`));
const OLD_CODES = '; a three-digit number is the old number of its line';
const lineAskedOf = (kind: ClientKind, asked: AskedWords): LineAsked | undefined => {
  const { words } = asked;
  if (words.length === 1 && /^[0-9]{5}$/.test(words[0])) return { target: { codes: [words[0]], fields: [] }, loose: [words[0]] };
  // #1342: two or more line codes ("15000 26000", "15000 and 26000"): each of those lines. An old three-digit T1 code is
  // its five-digit line; only three-digit codes keep to the line itself, as one does alone.
  if (words.length > 1 && words.every((word) => /^(?:[0-9]{3}|[0-9]{5})$/.test(word))) {
    const old = kind === 'person' && words.some((word) => word.length === 3);
    const codes = [...new Set(words.map((word) => (kind === 'person' && word.length === 3 ? `${word}00` : word)))];
    const target = { codes, fields: [] };
    return { target, read: `${readOf(kind, target)}${old ? OLD_CODES : ''}`, loose: words.every((word) => word.length === 3) ? [] : codes };
  }
  if (words.length === 1 && /^[0-9]{3}$/.test(words[0])) {
    if (kind === 'company') return { target: { codes: [words[0]], fields: [] }, loose: [] };
    const target = { codes: [`${words[0]}00`], fields: [] };
    return { target, read: `${readOf(kind, target)}; ${words[0]} is its old three-digit number`, loose: [] };
  }
  const target = lineByName(kind, asked);
  return target === undefined ? undefined : { target, read: readOf(kind, target), loose: [] };
};
// #1342 review: two or more lines joined by "and", "vs", "or", a comma or a slash ("net income and taxable income",
// "15000 and net income"): each of those lines, when every part is one. A part with no words in it ("please") is left out.
// #1365 review: "against" and "compared with" or "to" join two lines the same way
const JOINS = /\s*(?:[,;&+/]|\b(?:and|vs|versus|et|or|ou|against|compared?\s+(?:with|to))\b\.?)\s*/i;
const joinedLinesOf = (kind: ClientKind, text: string, names: ReadonlySet<string>): LineAsked | undefined => {
  const parts = text.split(JOINS).map((part) => wordsAsked(part, names)).filter((part) => part.words.length > 0);
  if (parts.length < 2) return undefined;
  const lines = parts.map((part) => lineAskedOf(kind, part));
  if (lines.some((line) => line === undefined)) return undefined;
  const each = lines.flatMap((line) => (line === undefined ? [] : [line]));
  const target = { codes: [...new Set(each.flatMap((line) => line.target.codes))], fields: [...new Set(each.flatMap((line) => line.target.fields))] };
  const old = kind === 'person' && parts.some((part) => part.words.some((word) => /^[0-9]{3}$/.test(word)));
  return { target, read: `${readOf(kind, target)}${old ? OLD_CODES : ''}`, loose: [...new Set(each.flatMap((line) => line.loose))] };
};
// #1380: two asks joined where one part is a line and another is only words ("net income and RRSP limit"): each part
// is looked for on its own, so neither is dropped; a part that finds nothing is named in a note.
type JoinedPart = { said: string; words: string[]; line?: LineAsked };
const mixedPartsOf = (kind: ClientKind, text: string, names: ReadonlySet<string>): JoinedPart[] | undefined => {
  const parts = text.split(JOINS).map((said) => ({ said: said.trim(), asked: wordsAsked(said, names) })).filter((part) => part.asked.words.length > 0);
  if (parts.length < 2) return undefined;
  const looked = parts.map(({ said, asked }) => ({ said, words: asked.words, line: lineAskedOf(kind, asked) }));
  if (!looked.some((part) => part.line !== undefined) || !looked.some((part) => part.line === undefined)) return undefined;
  // #1383 review: a part whose numbers no line has is a words part: "not understood", never "not on file" (#1357)
  return looked.map(({ said, words, line }) => ({ said, words,
    ...(line !== undefined && (line.target.fields.length > 0 || line.target.codes.some((code) => realCode(kind, code))) ? { line } : {}) }));
};
// A line part with no value is not on file (or not read yet); a words part found nothing, which is never "not on file".
// unknown: the not-understood note for the words parts, when a word in them is not understood.
const MAX_PARTS_SAID = 3;
export const partNotFoundNote = (lines: readonly string[], words: readonly string[], unread: boolean, when = '', unknown?: string): string => {
  const quoted = (parts: readonly string[]): string => listed([...new Set(parts)].slice(0, MAX_PARTS_SAID).map((part) => `"${part}"`));
  const rest = 'only the other part\'s rows are listed';
  return [
    lines.length === 0 ? '' : `No value for ${quoted(lines)}${when} ${unread ? 'has been read yet' : 'is on file'}; ${rest}.`,
    words.length === 0 ? '' : unknown !== undefined ? `${unknown} For the rest, ${rest}.` : `Nothing was found for ${quoted(words)}${when}, so ${rest}. Say so; never say it is not on file.`,
  ].filter((part) => part !== '').join(' ');
};
// #1342 review: a word that is one letter off a word of a line's name ("nett income", "taxble income"), when nothing
// was found: read as that line, and the answer says which word was taken for which. Only words that were not
// understood, made of letters only, 4 letters or more, and near exactly one word. #1342 review: with the same first
// letter ("swing" and "rowing" are never "owing", "said" never "paid"), and a letter changed only in a word of 5 letters
// or more ("pain" and "pair" are never "paid"; "nett" is "net", one letter more).
const oneEditApart = (left: string, right: string): boolean => {
  if (left === right || Math.abs(left.length - right.length) > 1) return false;
  let at = 0;
  while (at < left.length && left[at] === right[at]) at += 1;
  if (left.length === right.length) return left.slice(at + 1) === right.slice(at + 1);
  return left.length > right.length ? left.slice(at + 1) === right.slice(at) : left.slice(at) === right.slice(at + 1);
};
// #1357: common English words one letter away from a line's word ("neat", "nest", "newt" and "next" from "net",
// "taxi" from "tax", "duel" from "due", "wager" from "wage", "plaid" from "paid", "owning" from "owing"). The advisor
// typed a real word, so it is never taken as a typo. A small list kept here on purpose, not a dictionary: only words
// that are a near typo of a line's word matter.
const NOT_TYPOS: ReadonlySet<string> = new Set(['neat', 'nest', 'newt', 'next', 'taxi', 'taxa', 'duel', 'dude', 'dune',
  'wager', 'waged', 'plaid', 'owning']);
const lineWordsOf = (kind: ClientKind): string[] =>
  [...new Set([...LINES_BY_KIND[kind].keys()].flatMap((key) => key.split(' ')))].filter((word) => /^[a-z]{3,}$/.test(word));
const LINE_WORDS: Readonly<Record<ClientKind, readonly string[]>> = { person: lineWordsOf('person'), company: lineWordsOf('company') };
const nearestLine = (kind: ClientKind, asked: AskedWords, own: ReadonlySet<string>): LineAsked | undefined => {
  const taken: string[] = [];
  const fixed: string[] = [];
  for (const word of asked.keyWords) {
    if (LINE_WORDS[kind].includes(word) || KEPT_FOR_LINES.has(word) || understood(kind, word, own)) {
      fixed.push(word);
      continue;
    }
    const near = /^[a-z]{4,}$/.test(word) && !NOT_TYPOS.has(word)
      ? LINE_WORDS[kind].filter((one) => one[0] === word[0] && oneEditApart(word, one) && (word.length >= 5 || word.length !== one.length))
      : [];
    if (near.length !== 1) return undefined;
    fixed.push(near[0]);
    taken.push(`"${word}" as "${near[0]}"`);
  }
  if (taken.length === 0) return undefined;
  const target = lineByName(kind, { keyWords: fixed, words: fixed.filter((word) => !KEPT_FOR_LINES.has(word)) });
  return target === undefined ? undefined : { target, read: `${readOf(kind, target)}, taking ${listed(taken)}. Tell the advisor how it was read`, loose: [] };
};
// The field that is the line itself, as the readers name it: the T1's or the notice's line row (its own name may follow:
// t1.line_15000_total_income, noa.line_43500_total_payable, rowName in extract/noa-rows.ts), the T2's own line
// (t2_schedule_50.t2_line_300) or a T2 line on a page with no form number (t2_schedule_50.line_360, rowFieldName in
// extract/t2-rows.ts), or a key figure stored under that code (the notice's net income). A schedule's own line with the
// same number is not it: t2_schedule_50.schedule_1_line_300 is never the T2's line 300 (#1333 review).
// The T1's and the notice's line rows are a person's only: a company's line 300 is never a t1. or noa. row (#1339).
const LINE_ROW_STARTS: Readonly<Record<ClientKind, readonly string[]>> = { person: ['t1.line_', 'noa.line_'], company: [] };
const isTheLine = (kind: ClientKind, fieldName: string, code: string): boolean =>
  LINE_ROW_STARTS[kind].some((start) => matchesFigure({ code, name: '', fieldStart: `${start}${code}` }, fieldName))
  || fieldName === `t2_schedule_50.t2_line_${code}`
  || fieldName === `t2_schedule_50.line_${code}`
  || KEY_FIGURES.some((family) => family.figures.some((figure) => figure.code === code && matchesFigure(figure, fieldName)));
type LineOf = Pick<Placed, 'fieldName' | 'name' | 'line'>;
const inTarget = (kind: ClientKind, placed: LineOf, line: LineAsked): boolean =>
  line.target.fields.includes(placed.fieldName)
  || line.target.codes.some((code) => (line.loose.includes(code)
    ? placed.line === code || fieldWords(placed.fieldName, placed.name).has(code)
    : isTheLine(kind, placed.fieldName, code)));

// ---- #1324: documents not read (yet) ----

const BEING_READ = new Set(['UPLOADED', 'PROCESSING', 'WAITING_FOR_BUDGET']);
// #1342: a notice also holds a value for the year after its own (the RRSP deduction limit, KEY_FIGURES nextYear), so a
// notice for the year before a year asked is named too, saying which year it may hold. #1342 review: only when the
// line asked can be that value (the RRSP limit, or everything): a notice never holds the next year's net income.
const NEXT_YEAR_FIGURES = KEY_FIGURES.flatMap((family) => family.figures.flatMap((figure) =>
  (figure.nextYear === true && figure.field !== undefined ? [{ family: family.family, fieldName: figure.field, name: figure.name, line: figure.code === '' ? null : figure.code }] : [])));
const NEXT_YEAR_FAMILIES: ReadonlySet<string> = new Set(NEXT_YEAR_FIGURES.map((figure) => figure.family));
const NEXT = 'next';
const namesNextYearValue = (words: readonly string[]): boolean => {
  const rest = words.filter((word) => word !== NEXT && word !== 'year');
  // #1357 review round 3: "rest.length > 0" changes no answer, so no test can turn red without it: matchesWords
  // (field-words.ts) already finds nothing for no words. It is kept so this reads right on its own: "next" or
  // "next year" with no other word names no value.
  return rest.length > 0 && NEXT_YEAR_FIGURES.some((figure) => matchesWords(figure.fieldName, figure.name, rest.join(' ')));
};
const asksNextYearValue = (kind: ClientKind, line: LineAsked | undefined, words: readonly string[]): boolean =>
  words.length === 0 || NEXT_YEAR_FIGURES.some((figure) => (line !== undefined ? inTarget(kind, figure, line) : matchesWords(figure.fieldName, figure.name, words.join(' '))));
// A form with no year yet may be for any year asked, so it is named whatever the year.
const unreadOf = (documents: readonly RawRecord[], years: readonly number[], nextYearAsked: boolean): { unread: UnreadDocument[]; noYear: boolean; mayHold: Set<number> } => {
  const forNextYear = (family: string, year: number | undefined): boolean =>
    nextYearAsked && year !== undefined && NEXT_YEAR_FAMILIES.has(family) && years.includes(year + 1) && !years.includes(year);
  const kept = documents
    .map((record) => ({ record, status: textOf(record.status), year: yearOf(record.year), family: textOf(record.documentFamily) }))
    .filter(({ status, year, family }) => (BEING_READ.has(status) || status === 'FAILED')
      && (years.length === 0 || year === undefined || years.includes(year) || forNextYear(family, year)))
    .sort((left, right) => (right.year ?? 0) - (left.year ?? 0) || familyRank(left.family) - familyRank(right.family));
  return {
    unread: kept.map(({ status, year, family }) => ({
      document: `${unreadLabel(family, year)}${forNextYear(family, year) ? ` (it holds values for ${(year ?? 0) + 1} too)` : ''}`,
      state: status === 'FAILED' ? 'could not be read' : 'being read',
    })),
    noYear: kept.some(({ year }) => year === undefined),
    mayHold: new Set(kept.flatMap(({ year, family }) => (year === undefined ? [] : forNextYear(family, year) ? [year, year + 1] : [year]))),
  };
};
// "NOA 2025"; with no year yet, "a document with no year yet (T1)" so the note reads as a sentence.
const unreadLabel = (family: string, year: number | undefined): string => {
  if (year !== undefined) return documentLabel(family, year);
  const form = formName(family);
  return form === 'Document' ? 'a document with no year yet' : `a document with no year yet (${form})`;
};
const capitalized = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
const unreadNote = (unread: readonly UnreadDocument[]): string => {
  const reading = unread.filter((item) => item.state === 'being read').map((item) => item.document);
  const failed = unread.filter((item) => item.state === 'could not be read').map((item) => item.document);
  return [
    reading.length === 0 ? '' : `${capitalized(listed(reading))} ${reading.length === 1 ? 'is' : 'are'} still being read, so ${reading.length === 1 ? 'its values are' : 'their values are'} not here yet; ask again once read.`,
    failed.length === 0 ? '' : `${capitalized(listed(failed))} could not be read, so ${failed.length === 1 ? 'its values are' : 'their values are'} missing; a person needs to look at ${failed.length === 1 ? 'it' : 'them'} in WealFlow.`,
    'Say so; never say a value from these is not on file.',
  ].filter((part) => part !== '').join(' ');
};

// #1342: a notice prints what is owed twice, as its summary's "Balance due" and its account summary's "Amount due:".
// #1342 review: when a document lists both, the note says whether they are the same amount (one debt printed twice:
// give it once) or not (give both, each with its label); never add them up either way.
const owingTwiceNotes = (placedRows: readonly Placed[], rows: readonly ValueRow[]): string[] => {
  const byDocument = new Map<string, { document: string; due: Map<string, string> }>();
  placedRows.forEach((placed, at) => {
    if (placed.fieldName !== NOA_BALANCE_DUE && placed.fieldName !== NOA_AMOUNT_DUE) return;
    const key = textOf(placed.fact.extractedDocumentId) || placed.document;
    const entry = byDocument.get(key) ?? { document: placed.document, due: new Map<string, string>() };
    entry.due.set(placed.fieldName, rows[at]?.value ?? 'not read');
    byDocument.set(key, entry);
  });
  const both = [...byDocument.values()].filter((entry) => entry.due.size === 2);
  // An amount read on both rows is compared; a row not read, blank or hidden cannot be, nor one read as other text.
  const noValue = (value: string | undefined): boolean => value === undefined || value === 'not read' || value === 'blank' || value.startsWith('Hidden');
  const amount = (value: string | undefined): number | null => (value === undefined || noValue(value) ? null : amountCents(value));
  const kind = (entry: { due: Map<string, string> }): 'same' | 'differ' | 'unknown' | 'text' => {
    const values = [entry.due.get(NOA_BALANCE_DUE), entry.due.get(NOA_AMOUNT_DUE)];
    if (values.some(noValue)) return 'unknown';
    const [balance, due] = values.map(amount);
    if (balance === null || due === null) return 'text';
    return balance === due ? 'same' : 'differ';
  };
  const documentsOf = (wanted: string): string[] => [...new Set(both.filter((entry) => kind(entry) === wanted).map((entry) => entry.document))];
  const same = documentsOf('same');
  const differ = documentsOf('differ');
  const unknown = documentsOf('unknown');
  const text = documentsOf('text');
  return [
    same.length === 0 ? '' : `On ${listed(same)}, "Balance due" and "Amount due" are the same debt printed twice. Give it once; never add them together.`,
    differ.length === 0 ? '' : `On ${listed(differ)}, "Balance due" and "Amount due" are different amounts. Give both, each with its own label; never add them together.`,
    unknown.length === 0 ? '' : `On ${listed(unknown)}, "Balance due" and "Amount due" are both what is owed, but one of them has no amount read. Give each with its own label; never add them together.`,
    text.length === 0 ? '' : `On ${listed(text)}, "Balance due" and "Amount due" are both what is owed, but one of them is not a plain amount. Give each as read, with its own label; never add them together.`,
  ].filter((note) => note !== '');
};

// #1342 review: a five-digit code is a T1 line, and T1 lines are a person's: asked for a company, the answer says so
// instead of naming a T2 line that does not exist or saying the value is not on file.
const t1ForCompanyNote = (codes: readonly string[]): string =>
  `${listed(codes)} ${codes.length === 1 ? 'is a T1 line code' : 'are T1 line codes'}: T1 lines are for people, and this client is a company. Ask with ${CAN_LOOK_UP.company}.`;

export const SIN_LEFT_OUT = 'A number shaped like a SIN was left out; WealFlow never reads one.';
// #1365 (NV30): the mask may also hide a line number typed right before a SIN (it cannot know the line book), so
// when no line was read the reply says why and how to ask again
export const SIN_HID_LINE = 'The line could not be read because a number next to it was hidden with the SIN; ask again with only the line code or its name.';
// #1401: a SIN has nine digits, so words with fewer digits than that cannot hold one
const mayHoldId = (text: string): boolean => (text.match(/\p{N}/gu) ?? []).length >= 9;
// #1357: a country said with a line ("US income", "U.S. dividends"): no stored value says which country it came from,
// so the word is not used, and a note names it: it is never dropped silently. "US" counts in capitals or with full
// stops; "us" in lower case only right before an income word ("us income"), so "get us the net income" is the pronoun.
const COUNTRY_WORDS = /(?<![\p{L}\p{N}])(?:U\.S\.A\.|U\.S\.A|U\.S\.|U\.S|USA|US|[uU]\.[sS]\.(?:[aA]\.?)?|usa|[uU]nited [sS]tates|[aA]m[eé]ricaine?s?|[aA]merican|[eéEÉ]tats[- ][uU]nis)(?![\p{L}\p{N}])/gu;
const LOWER_US = /(?<![\p{L}\p{N}])us(?=\s+(?:income|dividends?|interest|pension|salary|wages|employment|tax|taxes|source|withholding)(?![\p{L}\p{N}]))/gu;
// A word of the client's own name ("US Holdings") is the name, not a country.
const countryOut = (text: string, names: ReadonlySet<string>): { text: string; dropped: string[] } => {
  const dropped: string[] = [];
  const drop = (word: string): string => {
    if (names.has(stem(plainText(word).replace(/[^a-z]/g, '')))) return word;
    dropped.push(word);
    return ' ';
  };
  const out = text.replace(COUNTRY_WORDS, drop).replace(LOWER_US, drop);
  return { text: dropped.length === 0 ? text : out.replace(/\s+/g, ' ').trim(), dropped: [...new Set(dropped.map((word) => word.trim()))] };
};
// The word named never has a digit in it (the patterns above have none), and the note is masked again.
export const countryNote = (dropped: readonly string[]): string =>
  maskSin(`${listed(dropped.filter((word) => !/[0-9]/.test(word)).map((word) => `"${shorten(word, MAX_NAMED_WORD)}"`))} was not used: no stored value says which country it came from, so the rows are not narrowed to it. Tell the advisor.`);
// ---- #1365: years, amounts, slip boxes, file names, blank lines and a named document ----

// "FY2025", "FY 2025" and "F.Y. 2025" are that tax year.
const FISCAL_YEAR = /(?<![\p{L}\p{N}])f\.?\s?y\.?\s*[-']?\s*((?:19|20)[0-9]{2})(?![\p{L}\p{N}])/giu;
const withoutFiscal = (text: string): string => (FISCAL_YEAR.test(text) ? text.replace(FISCAL_YEAR, ' $1 ').replace(/\s+/g, ' ').trim() : text);
// Two or more years passed as the year ("2024 and 2025", "this year and last year", "2025 vs 2024").
const YEAR_JOINS = /\s*(?:[,;&+/\-–]|(?<!\p{L})(?:and|vs|versus|et|or|ou|to|compared?\s+(?:with|to)|against)(?!\p{L})\.?)\s*/iu;
// Words that compare two years in the words asked ("total income vs last year", "net income compared with 2024").
const COMPARE_WORDS = '(?<![\\p{L}\\p{N}])(?:vs\\.?|versus|compared?\\s+(?:with|to)|against)(?![\\p{L}\\p{N}])';
// "vs last year", "compared with last year": the latest year on file (or the year asked) and the year before it, read
// once the client's documents are known (#1365 review: never the calendar's this year and last year).
const COMPARE_LAST = `${COMPARE_WORDS}\\s+(?:(?:the|her|his|their|its)\\s+)?(?:last|previous|prior)\\s+(?:tax\\s+)?year(?:['’]?s)?(?![\\p{L}\\p{N}])`;
const comparesLastYear = (text: string): boolean => new RegExp(COMPARE_LAST, 'iu').test(text);
const withoutCompareLast = (text: string): string => text.replace(new RegExp(COMPARE_LAST, 'giu'), ' ').replace(/\s+/g, ' ').trim();
export const compareLastNote = (base: number, latest: boolean): string =>
  `"Last year" in the comparison was read as the year before ${latest ? 'the latest year on file' : 'the year asked'}: ${base} and ${base - 1} are given, each row with its own year. Never add one year to another.`;
// #1365 review: a compare word compares years only when a year comes right after it ("2025 vs 2024", "vs 2023",
// "compared with the year 2024"); between two lines ("net income vs taxable income 2025", "net income 2025 vs
// taxable income") it just joins the lines
const YEAR_WORD = '(?<![\\p{N}])(?:19|20)[0-9]{2}(?![\\p{N}])';
const comparing = (text: string): boolean =>
  new RegExp(`${COMPARE_WORDS}\\s*(?:(?:the|tax|year|her|his|their|its)\\s+)*${YEAR_WORD}`, 'iu').test(text);
// #1365 re-review: only the compare word right before a year goes; one joining two lines stays and joins them
const withoutCompare = (text: string): string =>
  text.replace(new RegExp(`${COMPARE_WORDS}(?=\\s*(?:(?:the|tax|year|her|his|their|its)\\s+)*${YEAR_WORD})`, 'giu'), ' ').replace(/\s+/g, ' ').trim();
// "next year": no filed document holds its values yet.
const NEXT_YEAR_WORDS = '(?<![\\p{L}\\p{N}])(?:(?:next|coming|following|upcoming)\\s+(?:tax\\s+)?year(?:[\'’]?s)?|(?:l[\'’]\\s*)?ann[ée]e\\s+prochaine)(?![\\p{L}\\p{N}])';
const saysNextYear = (text: string): boolean => new RegExp(NEXT_YEAR_WORDS, 'iu').test(text);
const onlyNextYear = (text: string): boolean => text !== '' && text.replace(new RegExp(NEXT_YEAR_WORDS, 'giu'), ' ').trim() === '';
export const nextYearNote = (now: Date): string =>
  `Values are read from filed documents, so next year (${now.getFullYear() + 1}) has none yet. The RRSP limit for next year is printed on the notice of assessment: ask for "RRSP limit".`;
export const NEXT_YEAR_LIMIT = '"Next year" was read as the year after each notice: a notice prints the RRSP limit for the year after its own, so every notice\'s limit is listed, each row with the year it is for.';
// #1381: "difference between net income and taxable income" asks for both lines: each is given in its own rows.
const DIFFERENCE = /(?<![\p{L}\p{N}])(?:the\s+)?(?:difference|diff[ée]rence|diff)\s+(?:between|entre)(?![\p{L}\p{N}])/giu;
const withoutDifference = (text: string): string => text.replace(DIFFERENCE, ' ').replace(/\s+/g, ' ').trim();
export const DIFFERENCE_NOTE = 'A difference was asked: each line is given in its own rows, with its year and document. Work it out only from rows of the same year and say which rows it comes from.';
// #1404 (F1): a change in one line between two years typed whole into the line ("how much did total income change from
// 2024 to 2025", "difference in total income between 2024 and 2025"): the two years are kept as two years asked and
// the change words go, so the line is read; each year's value is given in its own rows and the note says how to compare
const YEAR_SPAN = new RegExp(`(?<![\\p{L}\\p{N}])(?:from|between|entre|de)\\s+(?:(?:the\\s+)?(?:tax\\s+)?year\\s+)?(${YEAR_WORD})\\s+(?:to|and|et|[àa])\\s+(?:(?:the\\s+)?(?:tax\\s+)?year\\s+)?(${YEAR_WORD})`, 'giu');
const CHANGE_WORDS = /(?<![\p{L}\p{N}])(?:how\s+much\s+(?:did|has|have|does|do|had|was|is)|(?:the\s+)?(?:changes?|changed|difference|diff[ée]rence|variation|increased?|decreased?|grew|growth|(?:go|went)\s+(?:up|down))(?:\s+(?:in|of|for|de|du|des))?)(?![\p{L}\p{N}])/giu;
const yearChangeOut = (text: string): { text: string; found: boolean } => {
  if (!new RegExp(YEAR_SPAN.source, 'iu').test(text)) return { text, found: false };
  const spanned = text.replace(YEAR_SPAN, ' $1 $2 ');
  const out = spanned.replace(CHANGE_WORDS, ' ');
  return { text: out.replace(/\s+/g, ' ').trim(), found: out !== spanned };
};
export const YEAR_CHANGE_NOTE = 'A change between two years was asked: each year\'s value is given in its own rows. Work it out only from rows of the same line, say which rows it comes from, and never add one year to another.';
// An amount typed into the question ("total income $61,480?") names no line: it is taken out before the words are
// read, after the SIN mask, and the answer says so.
const AMOUNT = /(?<![\p{L}\p{N}.,])(?:\$\s*[0-9][0-9,]*(?:\.[0-9]+)?|[0-9]{1,3}(?:,[0-9]{3})+(?:\.[0-9]+)?(?:\s*\$)?|[0-9]+\.[0-9]{2}(?:\s*\$)?|[0-9]+\s*\$)(?![\p{N}])/gu;
export const AMOUNT_LEFT_OUT = 'An amount in the question was not used to find the line; each row gives the amount on file.';
// #1380 (PM call after the #1383 re-review): a line number typed with a space or a comma inside it ("line 15 000",
// "line 15,000") is never joined into a code: groups joined that way can be a SIN typed in pieces, and a SIN's digits
// are never said back. Such an ask is not read at all: no line, no year and no digit of it is taken from it, and the
// answer says to type the line number again. Never "not on file", never every value listed.
const SPACED_CODE = /(?<![\p{L}\p{N}])(?:line|ligne)\s*(?:#|no\.?)?\s*[0-9]{1,3}(?:[ ,\u00a0\u2009\u202f][0-9]{3})+(?![\p{N}])/iu;
export const SPACED_CODE_NOTE = 'I did not understand the line number: a line number typed with a space or a comma inside it is not read, so nothing was looked up. Ask the advisor to type the line number again with no space or comma in it, or to name the line; never say it is not on file.';
// #1381: the line asked with nothing but such groups ("15,000", "15 000"), where a tool's line is asked on its own, is
// the same: never joined, never read, only detected
// #1381: a reject asked for by a bare "15,000" or "15 000" that reads as no line says the spaced-code hint too
const SPACED_ALONE = /^\s*(?:#|no\.?)?\s*[0-9]{1,3}(?:[ ,\u00a0\u2009\u202f][0-9]{3})+\s*$/iu;
const amountsOut = (text: string): { text: string; found: boolean } => {
  const out = text.replace(AMOUNT, ' ');
  return out === text ? { text, found: false } : { text: out.replace(/\s+([?.!,;:])/g, '$1').replace(/\s+/g, ' ').trim(), found: true };
};
// "is her total income checked": the line is read, and each row says its state anyway.
export const STATE_IN_QUESTION = 'Each row already says whether it is checked, unsure or held: give that with each value.';
// A file name is not a value.
const FILE_NAME_ASKED = /(?<!\p{L})(?:file\s*-?\s*names?|nom\s+(?:du\s+)?fichier)(?!\p{L})/iu;
export const FILE_NAME_NOTE = 'A file name is not a value, so it is not read here: each document\'s file name is on the Client page, in its document list.';
// A slip's box ("box 14"): slips' boxes are not read in the chat yet.
const BOX_ASKED = /(?<![\p{L}\p{N}])box(?:es)?\s*(?:no\.?\s*|#\s*)?[0-9]{1,3}(?!\p{N})/iu;
export const boxNote = (shown: string): string =>
  `"${shown}" is a box on a tax slip: slip boxes are not read in the chat yet. Ask for the T1 line the box goes to (a T4's box 14 is employment income, line 10100), or see the slip on the Client page.`;
// "nil", "blank lines", "N/A", "empty lines": the lines the reader marked blank (every line has an outcome).
const BLANK_WORDS: ReadonlySet<string> = new Set(['nil', 'blank', 'empty', 'na', 'null']);
const SAID_N_A = /(?<![\p{L}\p{N}])n\s?[/.]\s?a\.?(?![\p{L}\p{N}])/iu;
const BLANK_STATE = 'blank';
export const blankNote = (shown: string, count: number): string =>
  `"${shown}" was read as the lines marked blank on the form (empty, Nil or N/A): ${plural(count, 'line is', 'lines are')} listed, each with its document. Blank is the line's outcome, not a missing value.`;
export const noBlankNote = (when: string, unread: boolean): string =>
  `No line is marked blank for this client${when}${unread ? ' on the documents read so far' : ''}.`;
// A document named with the line ("the NOA's taxable income", "T1 net income"): only that document's rows, when it
// has the line; when it has not, the answer says so and then gives the others.
const DOCUMENT_FAMILY_OF: Readonly<Record<ClientKind, Readonly<Record<string, string>>>> = {
  person: { t1: 'T1', return: 'T1', t2: 'T2', noa: 'NOA', notice: 'NOA', assessment: 'NOA', reassessment: 'NOA' },
  company: { t1: 'T2', t2: 'T2', return: 'T2', noa: 'NOA', notice: 'NOA', assessment: 'NOA', reassessment: 'NOA' },
};
const namedFamily = (kind: ClientKind, asked: AskedWords): string | undefined => {
  const families = new Set((asked.all ?? []).flatMap((word) => (Object.hasOwn(DOCUMENT_FAMILY_OF[kind], word) ? [DOCUMENT_FAMILY_OF[kind][word]] : [])));
  return families.size === 1 ? [...families][0] : undefined;
};
export const onlyNamedNote = (family: string): string =>
  `Only the ${WHOLE_DOCUMENT_NAMES[family] ?? family} rows are given, as the question names it; each row names its document.`;
export const namedYearsLeftOutNote = (family: string, years: readonly number[]): string =>
  `The ${WHOLE_DOCUMENT_NAMES[family] ?? family} has no value for this line in ${years.join(' or ')}, so ${years.length === 1 ? 'that year is' : 'those years are'} left out; ask with a year to see the other documents' rows for it.`;
// #1373: with no year asked and a document named, a year it has no value for is left out (namedYearsLeftOutNote), so
// the years given are the document's, not every year on file
export const noYearAskedNote = (years: readonly number[], family?: string): string =>
  `No tax year was asked, so every year ${family === undefined ? 'on file' : `the ${WHOLE_DOCUMENT_NAMES[family] ?? family} has a value for`} is given (${years.join(', ')}); each row says its tax year. Say which year each value is for.`;
export const onlyNamedInNote = (family: string, years: readonly number[]): string =>
  `In ${years.join(' and ')} only the ${WHOLE_DOCUMENT_NAMES[family] ?? family} rows are given, as the question names it; each row names its document.`;
export const namedHasNoneNote = (family: string, when: string, state: UnreadDocument['state'] | undefined): string => {
  const name = WHOLE_DOCUMENT_NAMES[family] ?? family;
  if (state === 'being read') return `The ${name}${when} is still being read, so its value is not here yet; the rows below are from the other documents. Never say the ${name} has none.`;
  if (state === 'could not be read') return `The ${name}${when} could not be read, so its value is missing; the rows below are from the other documents. Never say the ${name} has none.`;
  return `The ${name} has no value for this line${when}; the rows below are from the other documents, each with its own document.`;
};

// #1365: the years asked. Words that compare ("vs", "compared with") with a year give two years: the years typed and
// passed, or with only one, that year and the year after it ("total income vs last year" is this year and last year).
// Two years passed as the year are both used.
const comparedNote = (years: readonly number[]): string => `Two years are compared (${years.join(', ')}): values for each are given, each row with its own year. Never add one year to another.`;
export const compareOneNote = (asked: number, other: number, latest: boolean): string =>
  `One year was compared (${asked}): it is given with ${other}, ${latest ? 'the latest year on file' : 'the year before it'}, each row with its own year. Never add one year to another.`;
const yearsAsked = (text: string, passed: number | undefined, passedYears: readonly number[]): YearAsked & { compareOne?: number } => {
  const typed = splitYears(text).years;
  if (comparing(text) && typed.length > 0) {
    const both = [...new Set([...typed, ...passedYears])];
    const field = splitYears(withoutCompare(text)).field;
    // one year compared: the other side is the latest year on file, read once the documents are known
    if (both.length === 1) return { field, year: undefined, years: both, compareOne: both[0], yearNote: comparedNote(both) };
    const years = both.sort((left, right) => right - left);
    return { field, year: undefined, years, yearNote: comparedNote(years) };
  }
  if (passedYears.length > 1) {
    const years = [...new Set([...typed, ...passedYears])];
    return { field: splitYears(text).field, year: undefined, years, yearNote: `More than one year was asked (${years.join(', ')}), so values for each of those years are given, each with its own year. Never add one year to another.` };
  }
  return yearAsked(text, passed);
};
// ---- #1381: one reader of the year and line words, for client_values, Reject and Edit ----

// The year as passed: four digits, "last year", "two years ago", "l'an dernier", FY2025, two years ("2024 and 2025"),
// or "next year". notYear: four digits that are no tax year (a typo such as 2205), or words that are no year.
export type YearsRead = { years: number[]; said: RelativeSaid[]; next: boolean } | { notYear: 'digits' | 'words' };
export const readYearWords = (asked: string, now: Date = new Date()): YearsRead => {
  // #1342: a year typed with a full stop or other sign after it ("2025.") is that year; digits in any script are plain
  const text = plainDigits(asked).trim().replace(/[.,;:!?]+$/, '').trim();
  if (onlyNextYear(text)) return { years: [], said: [], next: true };
  const counted = withRelativeYears(withoutFiscal(text), now);
  const parts = counted.text.split(YEAR_JOINS).filter((part) => part !== '');
  if (text !== '' && (parts.length === 0 || !parts.every((part) => YEAR_TEXT.test(part)))) {
    return { notYear: parts.length === 1 && /^[0-9]{4}$/.test(parts[0]) ? 'digits' : 'words' };
  }
  return { years: [...new Set(parts.map(Number))], said: counted.said, next: false };
};
export const notTaxYearNote = (yearsOnFile: readonly number[]): string =>
  `The year asked is not a tax year on file for this client${yearsOnFile.length === 0 ? '' : `: its documents are for ${yearsOnFile.join(', ')}`}. Ask the advisor which year they meant; never say the value is not on file.`;
const yearsOnFileOf = (documents: readonly RawRecord[]): number[] =>
  [...new Set(documents.filter((document) => textOf(document.status) !== 'REJECTED').flatMap((document) => yearOf(document.year) ?? []))].sort((left, right) => right - left);

// The line asked, as the values read takes it: a code (an old three-digit one too), a line's name in English or French,
// a typo one letter off, two lines joined. spaced: a code typed with a space or comma (never joined); sin: a SIN was in
// it (never read); everything: no line, every one; none: no line understood. years: those said in words beside the line
// ("last year"); extra: a number typed beside the line code that is not it (a year, an amount, another number).
export type LineWords = { read: 'line'; codes: string[]; fields: string[]; years: number[]; extra: boolean } | { read: 'spaced' | 'sin' | 'everything' | 'none' };
export const readLineWords = (kind: ClientKind, asked: string, now: Date = new Date()): LineWords => {
  const typed = withoutDifference(plainDigits(asked).trim());
  const counted = withRelativeYears(typed, now);
  // #1401: with fewer than nine digits typed no SIN can be in the words, so the SIN shape is checked on the text as
  // typed, before "last year" is swapped into digits (a line code beside that year is no SIN); with nine or more, as
  // before, after the swap
  const loose = !mayHoldId(typed);
  const checked = loose ? typed : counted.text;
  if (maskSin(checked) !== checked) return { read: 'sin' };
  if (SPACED_CODE.test(counted.text)) return { read: 'spaced' };
  // and the typed digits without the year words, so "2 years ago" names a year, not a number beside the line
  const bare = loose ? RELATIVE_YEARS.reduce((text, { pattern }) => text.replace(pattern, ' '), typed.normalize('NFC')).replace(/\s+/g, ' ').trim() : counted.text;
  const field = splitYears(amountsOut(withoutFiscal(counted.text)).text).field;
  const words = wordsAsked(field);
  if (words.words.length > 0 && words.words.every((word) => EVERYTHING.has(word))) return { read: 'everything' };
  const line = lineAskedOf(kind, words) ?? joinedLinesOf(kind, field, NO_NAMES) ?? nearestLine(kind, words, NO_NAMES);
  const codes = (line?.target.codes ?? []).filter((code) => realCode(kind, code));
  return line === undefined || codes.length + line.target.fields.length === 0 ? { read: SPACED_ALONE.test(bare) ? 'spaced' : 'none' } : {
    read: 'line', codes, fields: [...line.target.fields], years: counted.said.map((one) => one.year),
    // a form's own digits (T4, T1) are part of a word, not a number beside the line
    extra: (withoutFiscal(loose ? bare : plainDigits(asked)).match(/(?<!\p{L})[0-9]+(?!\p{L})/gu) ?? []).some((run) => !codes.includes(run) && !codes.includes(`${run}00`)),
  };
};

export const answerClientValues = async (source: ValueSource, ask: ClientValuesAsk, deadlineMs = VALUES_DEADLINE_MS, now: Date = new Date()): Promise<ClientValuesAnswer> => {
  // #1357 review: digits in any script are read as plain digits first, before the SIN mask and before a year or a line
  // code is read. #1365: "next year" passed as the year, "FY2025", and two years ("2024 and 2025", "this year and last
  // year"); #1381: read by the one year reader Reject and Edit use too. A four-digit typo (2205) is said not to be a tax
  // year on file, once the client's documents are known.
  const yearRead = readYearWords(ask.year ?? '', now);
  if ('notYear' in yearRead && yearRead.notYear === 'words') {
    throw new AskError('The year must be a four-digit tax year, such as 2025, or "this year" or "last year" (also "next year", "two years ago", FY2025, or two years such as "2024 and 2025").');
  }
  const typoYear = 'notYear' in yearRead;
  const nextYearPassed = 'next' in yearRead && yearRead.next;
  const passedYears = 'years' in yearRead ? yearRead.years : [];
  const lineText = plainDigits(ask.line ?? '').trim();
  // #1381: "difference between X and Y" asks for both lines
  const differenceAsked = withoutDifference(lineText) !== lineText;
  const lineWords = withoutDifference(lineText);
  const compareLast = comparesLastYear(lineWords);
  const typedLine = compareLast ? withoutCompareLast(lineWords) : lineWords;
  const passed = passedYears.length === 1 ? passedYears[0] : undefined;
  // #1342 review: a SIN typed into the line is masked before a year, a line code or a word is read from it, so none of
  // its digits is ever read as a line code or a year, or said back. #1401: with fewer than nine digits typed (no SIN
  // can be in them) it is masked as typed, before "last year" is swapped into digits, so a line code beside that year
  // is not taken for a SIN; with nine or more, as before, after the swap
  const loose = !mayHoldId(typedLine);
  const lineSaid = withRelativeYears(loose ? maskSin(typedLine) : typedLine, now);
  const maskedSaid = loose ? lineSaid.text : maskSin(lineSaid.text);
  const sinLeftOut = loose ? maskSin(typedLine) !== typedLine : maskedSaid !== lineSaid.text;
  // #1404 (F1): "change in total income from 2024 to 2025" is the line in two years (only where no SIN can be typed)
  const yearChange = loose ? yearChangeOut(maskedSaid) : { text: maskedSaid, found: false };
  const maskedLine = yearChange.text;
  // #1365: after the mask, "FY2025" is 2025 and an amount typed in the question is taken out
  const amounts = amountsOut(withoutFiscal(maskedLine));
  let asked = yearsAsked(amounts.text, passed, passedYears);
  const nextYearSaid = nextYearPassed || saysNextYear(maskedLine);
  const said = [...('said' in yearRead ? yearRead.said : []), ...lineSaid.said];
  if (asksForSin(lineText) || asksForSin(asked.field)) return { found: 'sin', message: SIN_NEVER_GIVEN };
  if (asksForBusinessNumber(lineText) || asksForBusinessNumber(asked.field)) return { found: 'business number', message: BUSINESS_NUMBER_NEVER_GIVEN };
  // The advisor's words are said back masked and short (#1324); #1357: a number no line has is never said back.
  // #1357 review round 2: invisible signs out first, then the SIN mask, then the number rule
  const echoText = (text: string): string => maskSin(withoutInvisible(text));
  // #1357 review round 3: the cap is decided once for both texts said back (the words in the notes and the line asked),
  // so a number is never hidden in one and said in the other
  const echoed = asked.field.trim() || lineText;
  const capFor = (used: (digits: string) => boolean): boolean =>
    [echoed, lineText].some((text) => unusedDigits(echoText(text), used) > MAX_UNUSED_DIGITS);
  const echo = (text: string, used: (digits: string) => boolean): string =>
    shorten(strayNumbersOut(echoText(text), used, capFor(used)), MAX_ECHO);
  // A year the read used: one of the years asked, which the answer names anyway
  const yearUsed = (digits: string): boolean => YEAR_TEXT.test(digits) && asked.years.includes(Number(digits));
  const answered = await withDeadline(async (open): Promise<ClientValuesAnswer> => {
    const found = await findOneClient(source.clients, ask.client);
    if (found.found === 'none') return { found: 'none', message: found.message };
    if (found.found === 'pick') {
      // #1365 (from #1366): one client found only with words left out ("wei chen burnaby") is asked about by name and
      // says what was left out, as the finder does (pickMessage); several say why they are not sure too
      if (found.partial) return { found: 'pick', message: `${pickMessage(found)} Never pick one yourself.`, matches: found.matches };
      const why = unsureWhy(found);
      return {
        found: 'several',
        message: `${howManyMatch(found)} Ask the advisor which one, then ask again with its id. Never pick one yourself.${why === '' ? '' : ` ${why}`}`,
        matches: found.matches,
      };
    }
    const id = textOf(found.record.id);
    const spaced = SPACED_CODE.test(maskedLine);
    if (spaced || typoYear) {
      const notes = [...(sinLeftOut ? [SIN_LEFT_OUT] : []), spaced ? SPACED_CODE_NOTE : notTaxYearNote(yearsOnFileOf(await source.clients.documents(found.kind, id)))];
      return {
        found: 'client',
        client: { id, kind: found.kind, name: clientName(found.kind, found.record) },
        asked: { years: passedYears, ...(lineText === '' ? {} : { line: echo(lineText, () => false) }) },
        rows: [],
        total: 0,
        unread: [],
        notes,
      };
    }
    // #1342 review: the words that name a value, without the client's own name, polite words or a document's name
    const names = nameWords(clientName(found.kind, found.record), ask.client);
    // #1342 review: "net income Rental" for a client named Rental: the name beside the line is left out when only that
    // makes a line
    const country = countryOut(asked.field, names);
    const withName = wordsAsked(country.text, names);
    const withoutName = wordsAsked(country.text, names, true);
    const chosen = lineAskedOf(found.kind, withName) === undefined && lineAskedOf(found.kind, withoutName) !== undefined ? withoutName : withName;
    // #1365: "is her total income checked": the state words are left out when other words name the value
    const withoutState = chosen.keyWords.filter((word) => !STATE_WORDS.has(word));
    const stateAsked = withoutState.length > 0 && withoutState.length < chosen.keyWords.length;
    const notState = (word: string): boolean => !STATE_WORDS.has(word);
    const question: AskedWords = stateAsked
      ? { keyWords: withoutState, words: chosen.words.filter(notState), ...(chosen.all === undefined ? {} : { all: chosen.all.filter(notState) }) }
      : chosen;
    const wholeAsked = wholeDocumentOf(found.kind, question);
    // #1357: a company's notice is no document it has: no rows, only the note
    const wholeDocument = wholeAsked?.none === true ? undefined : wholeAsked;
    const everything = question.words.length > 0 && question.words.every((word) => EVERYTHING.has(word));
    const words = everything ? [] : question.words;
    const search = words.join(' ');
    // #1365: "nil", "blank lines", "N/A", "empty lines": the lines marked blank
    const blankAsked = !everything && (question.keyWords.length > 0 ? question.keyWords.every((word) => BLANK_WORDS.has(word)) : SAID_N_A.test(asked.field));
    const understoodNone = !everything && !blankAsked && words.length === 0 && asked.field.trim() !== '';
    // #1357: a document's name never asks about the SIN ("T1" alone would find the T1's SIN field): only other words do
    const sinWords = words.filter((word) => !DOCUMENT_WORDS.has(word));
    const sinAsked = wholeAsked === undefined && sinWords.length > 0 && matchesWords(SIN_FIELD, SIN_TITLE, sinWords.join(' '));
    // #1342 review: a five-digit code asked for a company is a T1 line, and "tax year" is when, not what: no value is
    // looked for, and the answer says why instead of "not on file". #1357: only a code the T1 line book has.
    const t1Codes = found.kind === 'company' ? [...new Set(words.filter((word) => /^[0-9]{5}$/.test(word) && T1_CODES.has(word)))] : [];
    // #1357 review round 3: the numbers the read used, said back in the notes and rows anyway: the years asked, the T1
    // codes a company's note names, and (after the read) the lines looked up, an old three-digit T1 number with its line
    const usedOf = (codes: readonly string[]) => (digits: string): boolean => yearUsed(digits) || codes.includes(digits)
      || (found.kind === 'person' && digits.length === 3 && codes.includes(`${digits}00`));
    // Before the read only the years and the T1 codes are known; the one note that uses these words ("names when, not a
    // value") is for words with no line in them, so the read adds no line to it.
    let shown = echo(echoed, usedOf(t1Codes));
    // #1365: a file name and next year are no value on file: said instead of "not on file" (a slip's box, below, when
    // nothing is found for it)
    const nextYearOnly = nextYearSaid && !namesNextYearValue(words);
    const instead = FILE_NAME_ASKED.test(asked.field) ? FILE_NAME_NOTE
      : nextYearOnly ? nextYearNote(now)
        : t1Codes.length > 0 ? t1ForCompanyNote(t1Codes)
      : wholeAsked?.none === true ? wholeAsked.note
        : NOT_LINES.has(wordsKey(question.keyWords)) ? `"${shown}" names when, not a value: each row says its tax year. Ask with ${CAN_LOOK_UP[found.kind]}.` : undefined;
    let line = instead !== undefined || wholeDocument !== undefined || blankAsked ? undefined : lineAskedOf(found.kind, { keyWords: everything ? [] : question.keyWords, words }) ?? joinedLinesOf(found.kind, country.text, names);
    const [documentRecords, facts] = await Promise.all([source.clients.documents(found.kind, id), source.facts(found.kind, id, line?.target, open)]);
    const documents = new Map<string, RawRecord>();
    const documentYears = new Map<string, number>();
    for (const document of documentRecords) {
      documents.set(textOf(document.id), document);
      const year = yearOf(document.year);
      if (year !== undefined) documentYears.set(textOf(document.id), year);
    }
    // #1365 review: "vs last year" is the latest year on file (or the one year asked) and the year before it
    if (compareLast && asked.years.length <= 1) {
      const latest = Math.max(...documentRecords.filter((document) => textOf(document.status) !== 'REJECTED').flatMap((document) => yearOf(document.year) ?? []));
      const base = asked.years[0] ?? (Number.isFinite(latest) ? latest : undefined);
      if (base !== undefined) asked = { ...asked, year: undefined, years: [base, base - 1], yearNote: compareLastNote(base, asked.years.length === 0) };
    }
    // #1365 review: one year compared ("total income vs 2023") is given with the latest year on file (or, when that is
    // the year asked, the year before it)
    if (asked.compareOne !== undefined) {
      const latest = Math.max(...documentRecords.filter((document) => textOf(document.status) !== 'REJECTED').flatMap((document) => yearOf(document.year) ?? []));
      const isLatest = Number.isFinite(latest) && latest !== asked.compareOne;
      const other = isLatest ? latest : asked.compareOne - 1;
      asked = { ...asked, years: [other, asked.compareOne].sort((left, right) => right - left), yearNote: compareOneNote(asked.compareOne, other, isLatest) };
    }
    const placedAll: Placed[] = [];
    // #1342: the words of every value this client has stored, so a word is never said not understood when it names one
    const ownWords = new Set<string>();
    // and whether the words, without the spouse's, find one of them ("spouse income": this client has an income)
    const notSpouse = words.filter((word) => !SPOUSE_WORDS.has(word));
    let spouseAsked = false;
    for (const fact of facts.records) {
      const placed = placeOf(fact, documents, documentYears);
      if (placed === undefined) continue;
      placedAll.push(placed);
      for (const word of fieldWords(placed.fieldName, placed.name)) ownWords.add(word);
      if (notSpouse.length > 0 && notSpouse.length < words.length && !spouseAsked) spouseAsked = matchesWords(placed.fieldName, placed.name, notSpouse.join(' '));
    }
    const mixed = line === undefined && instead === undefined && wholeDocument === undefined && !blankAsked && !everything ? mixedPartsOf(found.kind, country.text, names) : undefined;
    const inPart = (placed: Placed, part: JoinedPart): boolean =>
      (part.line !== undefined ? inTarget(found.kind, placed, part.line) : matchesWords(placed.fieldName, placed.name, part.words.join(' ')));
    const fitting = (asking: LineAsked | undefined): Placed[] => (instead !== undefined ? [] : placedAll.filter((placed) => (asking !== undefined
      ? inTarget(found.kind, placed, asking)
      : mixed !== undefined ? mixed.some((part) => inPart(placed, part))
      : wholeDocument !== undefined ? placed.family === wholeDocument.family
        : blankAsked ? textOf(placed.fact.extractionState) === BLANK_STATE
          : words.length === 0 || matchesWords(placed.fieldName, placed.name, search))));
    let matching = fitting(line);
    // #1357: a code typed that is no real line, and no line this client has stored, is left out of the read and never
    // said back; when no code typed is one, the words were not understood (said below, without the number)
    if (line !== undefined) {
      const asking = line;
      const real = asking.target.codes.filter((code) => realCode(found.kind, code)
        || matching.some((placed) => inTarget(found.kind, placed, { target: { codes: [code], fields: [] }, loose: asking.loose })));
      if (real.length === 0 && asking.target.fields.length === 0) line = undefined;
      else if (real.length < asking.target.codes.length) {
        const target = { codes: real, fields: asking.target.fields };
        const old = found.kind === 'person' && words.some((word) => /^[0-9]{3}$/.test(word) && real.includes(`${word}00`));
        line = { target, read: `${readOf(found.kind, target)}${old ? OLD_CODES : ''}; a number that is no line code was left out`, loose: asking.loose.filter((code) => real.includes(code)) };
      }
    }
    // #1342 review: nothing found for a word one letter off a line's name: that line (a words search read every value)
    if (matching.length === 0 && line === undefined && wholeDocument === undefined && words.length > 0 && !sinAsked && !blankAsked && instead === undefined) {
      const near = nearestLine(found.kind, question, ownWords);
      if (near !== undefined) {
        line = near;
        matching = fitting(near);
      }
    }
    const yearKeyOf = (row: Placed): number | null => row.taxYear ?? row.forYear ?? null;
    const inYear = (row: Placed): boolean => asked.years.length === 0
      || (row.taxYear !== null && asked.years.includes(row.taxYear))
      || (row.forYear !== undefined && asked.years.includes(row.forYear));
    let inYearRows = matching.filter(inYear).sort(byYearThenForm);
    const when = asked.years.length === 0 ? '' : ` in ${asked.years.join(' or ')}`;
    const { unread, noYear, mayHold } = unreadOf(documentRecords, asked.years, asksNextYearValue(found.kind, line, wholeDocument?.family === 'NOA' ? [] : words));
    // #1365: the line asked has no value, but a nearby line read with it has ("tax paid": no tax deducted,
    // the total payable is on file): that line is shown, and the note says which is which
    let orElseNote: string | undefined;
    const orElse = line?.target.orElse ?? [];
    // #1365 review: decided per year, so one year's own line never hides another year's nearby line
    if (line !== undefined && orElse.length > 0) {
      const withLine = new Set(inYearRows.map(yearKeyOf));
      const nearby = fitting({ target: { codes: orElse, fields: [] }, loose: [] }).filter(inYear).filter((row) => !withLine.has(yearKeyOf(row)));
      if (nearby.length > 0) {
        inYearRows = [...inYearRows, ...nearby].sort(byYearThenForm);
        const missing = listed(line.target.codes.map((code) => `${lineName(found.kind, code).toLowerCase()} (line ${code})`));
        const shownInstead = listed(orElse.map((code) => `${lineName(found.kind, code)} (line ${code})`));
        const missingYears = [...new Set(nearby.map(yearKeyOf))].filter((year): year is number => year !== null);
        const missingWhen = withLine.size === 0 ? when : missingYears.length === 0 ? '' : ` in ${missingYears.join(' or ')}`;
        orElseNote = `No ${missing} ${unread.length > 0 ? 'has been read' : 'is on file'}${missingWhen}. ${shownInstead} is listed instead${withLine.size === 0 ? '' : ' for that year'}, as the nearest line on file; it is not the same line: say which line each amount is.`;
      }
    }
    // #1365: a document named with the line narrows the rows to it, when it has the line
    const family = wholeDocument === undefined && !everything && (line !== undefined || words.length > 0 || blankAsked) ? namedFamily(found.kind, question) : undefined;
    const familyNotes: string[] = [];
    // #1373: the named document's years only, when a year on file was left out because it has no value there
    let onlyFamilyYears = false;
    if (family !== undefined && inYearRows.length > 0) {
      // #1365 review: decided per year: a year the named document has the line for gives only its rows; a year it has
      // not gives that year's other rows, with a note for that year
      const stateOf = (years: readonly number[]): UnreadDocument['state'] | undefined => {
        const named = documentRecords.filter((document) => textOf(document.documentFamily) === family && textOf(document.status) !== 'REJECTED'
          && (years.length === 0 || years.includes(yearOf(document.year) ?? -1)));
        return named.some((document) => BEING_READ.has(textOf(document.status))) ? 'being read'
          : named.some((document) => textOf(document.status) === 'FAILED') ? 'could not be read' : undefined;
      };
      const ofFamily = inYearRows.filter((row) => row.family === family);
      if (asked.years.length === 0) {
        // no year asked: only the named document's rows, as before; the years it lacks are named, their other rows
        // left out (#1365 re-review: never another document's value read as the named one's)
        if (ofFamily.length === 0) familyNotes.push(namedHasNoneNote(family, when, stateOf(asked.years)));
        else {
          const leftOut = [...new Set(inYearRows.filter((row) => !ofFamily.includes(row)).map(yearKeyOf))]
            .filter((year): year is number => year !== null && !ofFamily.some((row) => yearKeyOf(row) === year));
          if (ofFamily.length < inYearRows.length) familyNotes.push(onlyNamedNote(family));
          if (leftOut.length > 0) familyNotes.push(namedYearsLeftOutNote(family, leftOut));
          onlyFamilyYears = leftOut.length > 0;
          inYearRows = ofFamily;
        }
      } else {
        // years asked: decided per year. A year the named document has the line for gives only its rows; a year it
        // has not gives that year's other rows, with a note for that year
        const yearKeys = [...new Set(inYearRows.map(yearKeyOf))];
        const kept: Placed[] = [];
        const narrowed: number[] = [];
        const lacking: (number | null)[] = [];
        for (const key of yearKeys) {
          const ofYear = inYearRows.filter((row) => yearKeyOf(row) === key);
          const named = ofYear.filter((row) => row.family === family);
          kept.push(...(named.length > 0 ? named : ofYear));
          if (named.length === 0) lacking.push(key);
          else if (named.length < ofYear.length && key !== null) narrowed.push(key);
        }
        if (lacking.length === yearKeys.length) familyNotes.push(namedHasNoneNote(family, when, stateOf(asked.years)));
        else {
          // the "only ... rows" note is given only when no other document's rows remain
          if (kept.length < inYearRows.length) familyNotes.push(lacking.length === 0 ? onlyNamedNote(family) : onlyNamedInNote(family, narrowed));
          for (const key of lacking) familyNotes.push(namedHasNoneNote(family, key === null ? '' : ` in ${key}`, stateOf(key === null ? [] : [key])));
        }
        inYearRows = kept.sort(byYearThenForm);
      }
    }
    // #1357: a reassessment is read as the latest notice on file (in the years asked)
    const all = wholeDocument?.latest === true ? inYearRows.filter((row) => row.taxYear === inYearRows[0]?.taxYear) : inYearRows;
    const listedRows = all.slice(0, MAX_ROWS);
    const values = listedRows.length === 0 ? [] : await source.values(found.kind, id, listedRows.map((placed) => placed.factId));
    const valueById = new Map(values.map((value) => [textOf(value.id), value]));
    const rows = listedRows.map((placed) => rowOf(placed, valueById.get(placed.factId)));

    const used = usedOf([...t1Codes, ...(line?.target.codes ?? [])]);
    shown = echo(echoed, used);
    const notes: string[] = [];
    if (instead !== undefined) notes.push(instead);
    if (sinLeftOut) notes.push(SIN_LEFT_OUT);
    if (sinLeftOut && line === undefined && instead === undefined && wholeDocument === undefined && !blankAsked) notes.push(SIN_HID_LINE);
    if (amounts.found) notes.push(AMOUNT_LEFT_OUT);
    if (differenceAsked && rows.length > 0) notes.push(DIFFERENCE_NOTE);
    if (yearChange.found && rows.length > 0) notes.push(YEAR_CHANGE_NOTE);
    // #1342: nothing found, in any year, for words it did not understand: said first, and never that the value is not on
    // file. A line code or a line's name was understood.
    const notUnderstood = matching.length === 0 && !sinAsked && !blankAsked && line === undefined && instead === undefined && wholeDocument === undefined ? (BOX_ASKED.test(asked.field) ? boxNote(shown) : notUnderstoodNote(found.kind, shown, words, ownWords, spouseAsked)) : undefined;
    if (notUnderstood !== undefined) notes.push(notUnderstood);
    // #1383 review: each part is judged in the year asked; a part with a value only in another year is named too
    const yearRows = matching.filter(inYear);
    if (mixed !== undefined && yearRows.length > 0) {
      const missed = mixed.filter((part) => !yearRows.some((placed) => inPart(placed, part)));
      const saidOf = (lines: boolean): string[] => missed.filter((part) => (part.line !== undefined) === lines).map((part) => echo(part.said, used));
      const unknown = notUnderstoodNote(found.kind, [...new Set(saidOf(false))].slice(0, MAX_PARTS_SAID).join(' and '), [...new Set(missed.flatMap((part) => (part.line === undefined ? part.words : [])))], ownWords, false);
      if (missed.length > 0) notes.push(partNotFoundNote(saidOf(true), saidOf(false), unread.length > 0, when, unknown));
    }
    const unsure = rows.filter((row) => row.status === 'unsure').length;
    const held = rows.filter((row) => row.status === 'held').length;
    if (unsure + held > 0) {
      notes.push(`${plural(unsure, 'value is', 'values are')} UNSURE and ${plural(held, 'value is', 'values are')} HELD (each row's reason says why). Say so when you give them; never present them as checked.`);
    }
    if (line?.read !== undefined) notes.push(`"${shown}" was read as ${line.read}.`);
    if (line?.target.note !== undefined) notes.push(line.target.note);
    if (orElseNote !== undefined) notes.push(orElseNote);
    notes.push(...familyNotes);
    if (stateAsked) notes.push(STATE_IN_QUESTION);
    if (nextYearPassed && !nextYearOnly) notes.push(NEXT_YEAR_LIMIT);
    if (blankAsked && rows.length > 0) notes.push(blankNote(shown, all.length));
    if (wholeDocument?.note !== undefined) notes.push(wholeDocument.note);
    if (wholeDocument?.latest === true) {
      notes.push(`${REASSESSMENT_READ}${all.length === 0 ? '' : ` (${all[0].document})`}: WealFlow does not mark which notice is a reassessment, so check the notice's date with the advisor.`);
    } else if (wholeDocument !== undefined) {
      notes.push(`"${shown}" was read as the whole ${WHOLE_DOCUMENT_NAMES[wholeDocument.family] ?? wholeDocument.family}: its values are listed, each row with its document and tax year.`);
    }
    if (country.dropped.length > 0) notes.push(countryNote(country.dropped));
    if (wholeDocument === undefined && family === undefined && documentDropped(question) && new Set(rows.map((row) => row.document)).size > 1) notes.push(EVERY_DOCUMENT);
    notes.push(...owingTwiceNotes(listedRows, rows));
    if (everything) notes.push(`"${shown}" means no line filter: every stored value is listed.`);
    if (understoodNone) notes.push(`No line words were understood in "${shown}", so every stored value is listed. Ask with a line code (15000) or a line's name (net income) to narrow it.`);
    if (asked.yearNote !== undefined) notes.push(asked.yearNote);
    if (all.length > MAX_ROWS) notes.push(`Only the first ${MAX_ROWS} of ${all.length} values are listed. Ask with a year or a line to narrow it.`);
    if (!facts.complete) notes.push('Not every stored value of this client could be read, so a value may be missing. Ask with a line code to narrow the read.');
    if (sinAsked) notes.push(SIN_NEVER_GIVEN);
    if (unread.length > 0) notes.push(unreadNote(unread));
    // A year asked with no document at all says so, beside the years that have one. Not while a form with no year yet
    // is being read or could not be read: it may be that year's (#1333 review).
    const yearsOnFile = yearsOnFileOf(documentRecords);
    for (const year of asked.years) {
      const answeredFor = rows.some((row) => row.taxYear === year || row.forYear === year);
      // #1342: nor while a form that may hold that year's values (a notice for the year before) is not read yet
      if (answeredFor || yearsOnFile.includes(year) || noYear || mayHold.has(year)) continue;
      notes.push(`There is no document for ${year} on file for this client. ${yearsOnFile.length === 0 ? 'It has no documents with a year yet.' : `Its documents are for ${yearsOnFile.join(', ')}.`}`);
    }
    if (rows.length === 0 && blankAsked) notes.push(noBlankNote(when, unread.length > 0));
    if (rows.length === 0 && !sinAsked && !blankAsked && notUnderstood === undefined && instead === undefined) {
      const what = words.length === 0 ? 'stored value' : `value for "${shown}"`;
      // "this year" is often the year not filed yet: the year before is the one to try.
      const lastYear = now.getFullYear() - 1;
      const thisYearSaid = said.some((item) => item.year === now.getFullYear()) && !asked.years.includes(lastYear);
      const tryLast = thisYearSaid ? ` Try last year (${lastYear}).` : '';
      if (unread.length > 0) {
        notes.push(`No ${what}${when} has been read yet, because of the documents above. Never say it is not on file.${tryLast}`);
      } else {
        const otherYears = [...new Set(matching.flatMap((row) => (row.taxYear === null ? [] : [row.taxYear])))].sort((left, right) => right - left);
        const elsewhere = asked.years.length > 0 && otherYears.length > 0 ? ` It is on file for ${otherYears.join(', ')}.` : '';
        notes.push(`No ${what}${when} is on file for this client.${elsewhere}${tryLast}`);
      }
    }
    // The tax year used is always said, and how a "this year" or "last year" was counted.
    const counted = said.map((item) => `"${shorten(item.said, MAX_ECHO)}" was taken as tax year ${item.year}, counted from today (${dayText(now)})`);
    if (asked.years.length === 1) {
      notes.push(`Tax year used: ${asked.years[0]}.${counted.length === 0 ? '' : ` ${counted.join('; ')}.`} Tell the advisor which tax year this is.`);
    } else if (asked.years.length > 1) {
      notes.push(`Tax years used: ${asked.years.join(', ')}.${counted.length === 0 ? '' : ` ${counted.join('; ')}.`} Each row says its tax year.`);
    } else {
      // No year asked and nothing given: no year was used, so there is none to say.
      const rowYears = [...new Set(rows.flatMap((row) => (row.taxYear === null ? [] : [row.taxYear])))].sort((left, right) => right - left);
      if (rowYears.length > 0) notes.push(noYearAskedNote(rowYears, onlyFamilyYears ? family : undefined));
    }
    return {
      found: 'client',
      client: { id, kind: found.kind, name: clientName(found.kind, found.record) },
      asked: { years: asked.years, ...(lineText === '' ? {} : { line: echo(lineText, used) }) },
      rows,
      total: all.length,
      unread,
      notes,
    };
  }, deadlineMs);
  return answered ?? { found: 'timeout', message: `The CRM did not answer within ${Math.round(deadlineMs / 1000)} seconds. Ask again in a moment, or narrow it with a year or a line code.` };
};
