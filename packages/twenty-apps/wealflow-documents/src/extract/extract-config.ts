import { WaitingForBudgetError } from '../sin-gate/spend.ts';

// Reading values (#522, #523): the model and its prices are config, never code.
// The gate's model list (destinations.ts) still has the last word: a model set here that is not
// on it is refused before anything is reserved or sent.

export const EXTRACT_MODEL_VARIABLE = 'WEALFLOW_EXTRACT_MODEL';
export const EXTRACT_PRICE_IN_VARIABLE = 'MISTRAL_EXTRACT_USD_PER_MTOK_IN';
export const EXTRACT_PRICE_OUT_VARIABLE = 'MISTRAL_EXTRACT_USD_PER_MTOK_OUT';
export const EXTRACT_MAX_INPUT_TOKENS_VARIABLE = 'WEALFLOW_EXTRACT_MAX_INPUT_TOKENS';
// #650: who reads a T1's lines. README, "Reading values", says what each does.
export const T1_LINES_VARIABLE = 'WEALFLOW_T1_LINES';
export const T1_LINES_MODES = ['ai', 'rules', 'compare'] as const;
export type T1LinesMode = (typeof T1_LINES_MODES)[number];
export const DEFAULT_T1_LINES_MODE: T1LinesMode = 'ai';
// #879: who reads a notice's rows. The rules by default: the same page words then
// read the same every time. The same three choices as the T1's.
export const NOA_ROWS_VARIABLE = 'WEALFLOW_NOA_ROWS';
export const DEFAULT_NOA_ROWS_MODE: T1LinesMode = 'rules';

export const DEFAULT_EXTRACT_MODEL = 'mistral-small-latest';
export const DEFAULT_MAX_INPUT_TOKENS = 100_000;

export type ExtractPrices = { usdPerMillionIn: number; usdPerMillionOut: number };

// The SDK's enums are passed in so these tests run without the SDK installed.
export const buildExtractApplicationVariables = <TTextType extends string, TNumberType extends string>(
  textType: TTextType,
  numberType: TNumberType,
) => ({
  [EXTRACT_MODEL_VARIABLE]: {
    universalIdentifier: 'b523d001-7f3a-4c2d-8e1f-523000000301',
    label: 'Model that reads values',
    description: 'The Mistral model that reads a document’s values from its masked words. Empty, no values are read.',
    type: textType,
    scope: 'WORKSPACE' as const,
    isSecret: false as const,
    value: DEFAULT_EXTRACT_MODEL,
  },
  [EXTRACT_PRICE_IN_VARIABLE]: {
    universalIdentifier: 'b523d002-7f3a-4c2d-8e1f-523000000302',
    label: 'Reading values: price a million words in (USD)',
    description: 'Mistral’s price a million input tokens. Unset, no values are read.',
    type: numberType,
    scope: 'WORKSPACE' as const,
    isSecret: false as const,
  },
  [EXTRACT_PRICE_OUT_VARIABLE]: {
    universalIdentifier: 'b523d003-7f3a-4c2d-8e1f-523000000303',
    label: 'Reading values: price a million words out (USD)',
    description: 'Mistral’s price a million output tokens. Unset, no values are read.',
    type: numberType,
    scope: 'WORKSPACE' as const,
    isSecret: false as const,
  },
  [EXTRACT_MAX_INPUT_TOKENS_VARIABLE]: {
    universalIdentifier: 'b523d004-7f3a-4c2d-8e1f-523000000304',
    label: 'Reading values: longest document (tokens)',
    description: 'A longer document is not sent; the advisor is asked to split it.',
    type: numberType,
    scope: 'WORKSPACE' as const,
    isSecret: false as const,
    value: DEFAULT_MAX_INPUT_TOKENS,
  },
  [T1_LINES_VARIABLE]: {
    universalIdentifier: 'b650d001-7f3a-4c2d-8e1f-650000000301',
    label: 'Reading values: who reads a T1’s lines',
    description:
      'ai: the AI reads them. rules: fixed rules read them. compare: the AI’s are kept, and the rules’ reading is added, held, only on lines where the two differ. Anything else reads as ai. Set it before the T1 is uploaded.',
    type: textType,
    scope: 'WORKSPACE' as const,
    isSecret: false as const,
    value: 'rules',
  },
  [NOA_ROWS_VARIABLE]: {
    universalIdentifier: 'b879d001-afab-4cbd-aebf-abcdefabcdef',
    label: 'Reading values: who reads a notice’s rows',
    description:
      'rules: fixed rules read the rows, the three incomes and the RRSP limit, and the AI is asked only for the rest. ai: the AI reads them all. compare: the AI’s are kept, and the log counts where the rules’ reading differs. Anything else reads as rules. Set it before the notice is uploaded.',
    type: textType,
    scope: 'WORKSPACE' as const,
    isSecret: false as const,
    value: DEFAULT_NOA_ROWS_MODE,
  },
});

const MODEL_ID = /^[a-z0-9][a-z0-9.-]{0,63}$/;

// undefined: not set up, so the document waits in PROCESSING and nothing is spent
export const readExtractModel = (environment: Record<string, string | undefined>): string | undefined => {
  const model = (environment[EXTRACT_MODEL_VARIABLE] ?? '').trim();
  return MODEL_ID.test(model) ? model : undefined;
};

const readPrice = (environment: Record<string, string | undefined>, name: string): number => {
  const text = (environment[name] ?? '').trim();
  const price = Number(text);
  // a price of 0 would reserve nothing against the monthly cap
  if (text === '' || !Number.isFinite(price) || price <= 0) {
    throw new WaitingForBudgetError(`${name} is not set to a price`);
  }
  return price;
};

export const readExtractPrices = (environment: Record<string, string | undefined>): ExtractPrices => ({
  usdPerMillionIn: readPrice(environment, EXTRACT_PRICE_IN_VARIABLE),
  usdPerMillionOut: readPrice(environment, EXTRACT_PRICE_OUT_VARIABLE),
});

export const readMaxInputTokens = (environment: Record<string, string | undefined>): number => {
  const text = (environment[EXTRACT_MAX_INPUT_TOKENS_VARIABLE] ?? '').trim();
  return /^[1-9][0-9]{0,8}$/.test(text) ? Number(text) : DEFAULT_MAX_INPUT_TOKENS;
};

// any value but the three reads as rules (#879)
export const readNoaRowsMode = (environment: Record<string, string | undefined>): T1LinesMode => {
  const text = (environment[NOA_ROWS_VARIABLE] ?? '').trim().toLowerCase();
  return T1_LINES_MODES.find((mode) => mode === text) ?? DEFAULT_NOA_ROWS_MODE;
};

// any value but the three reads as ai: what a T1 has always had
export const readT1LinesMode = (environment: Record<string, string | undefined>): T1LinesMode => {
  const text = (environment[T1_LINES_VARIABLE] ?? '').trim().toLowerCase();
  return T1_LINES_MODES.find((mode) => mode === text) ?? DEFAULT_T1_LINES_MODE;
};
