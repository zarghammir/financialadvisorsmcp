import { accessSync, chmodSync, constants, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { FEATURES } from './features.ts';

export type OnboardingStepId =
  | 'welcome'
  | 'connect_crm'
  | 'choose_provider'
  | 'choose_features'
  | 'choose_documents'
  | 'guidelines'
  | 'first_check'
  | 'done';

export type OnboardingStep = {
  id: OnboardingStepId;
  question: string;
  allowed: readonly string[];
  multi: boolean;
};

export type OnboardingState = {
  currentStep: OnboardingStepId;
  answers: Record<string, string>;
};

export type OnboardingView = {
  currentStep: OnboardingStepId;
  question: string;
  remaining: readonly string[];
  answers: Record<string, string>;
  done: boolean;
};

// #1325: each question in plain words, with the answers it takes named in it.
export const ONBOARDING_STEPS: readonly OnboardingStep[] = [
  { id: 'welcome', question: 'Welcome to WealFlow. Say "yes" to start.', allowed: ['yes'], multi: false },
  {
    id: 'connect_crm',
    question: 'Have your firm\'s WealFlow web address and access key been added to this chat app\'s settings for WealFlow? Say "yes" or "no".',
    allowed: ['yes', 'no'],
    multi: false,
  },
  {
    id: 'choose_provider',
    question: 'Which AI should read your documents? Say "claude-local" (Claude on this computer), "codex-local" (Codex on this computer) '
      + 'or "openai-compatible" (another AI service your firm uses).',
    allowed: ['claude-local', 'codex-local', 'openai-compatible'],
    multi: false,
  },
  {
    id: 'choose_features',
    question: 'Which WealFlow features do you want in the chat? Name them with commas between, as list_features names them, such as "find_client, client_values".',
    allowed: FEATURES.map((feature) => feature.id),
    multi: true,
  },
  {
    id: 'choose_documents',
    question: 'Which kinds of documents should WealFlow read? Name them with commas between: T1 (personal tax return), T2 (company tax return), '
      + 'NOA (notice of assessment), CRA_ACCOUNT_STATEMENT (CRA account statement), CORPORATE_FINANCIALS (financial statements), TAX_FORM (tax slips).',
    allowed: ['T1', 'T2', 'NOA', 'CRA_ACCOUNT_STATEMENT', 'CORPORATE_FINANCIALS', 'TAX_FORM'],
    multi: true,
  },
  { id: 'guidelines', question: 'Did you read WealFlow\'s rules (the guidelines tool shows them), and do you accept them? Say "yes".', allowed: ['yes'], multi: false },
  { id: 'first_check', question: 'Do you want to check the setup now? Say "yes" or "no".', allowed: ['yes', 'no'], multi: false },
  { id: 'done', question: 'Onboarding is complete. To start over, ask to reset onboarding.', allowed: [], multi: false },
];

const ONBOARDING_FILE = 'onboarding.json';

const stepById = (id: string): OnboardingStep | undefined => {
  return ONBOARDING_STEPS.find((step) => step.id === id);
};

const stepIndex = (id: OnboardingStepId): number => {
  return ONBOARDING_STEPS.findIndex((step) => step.id === id);
};

const freshState = (): OnboardingState => {
  return { currentStep: 'welcome', answers: {} };
};

export const createView = (state: OnboardingState): OnboardingView => {
  const index = stepIndex(state.currentStep);
  return {
    currentStep: state.currentStep,
    question: stepById(state.currentStep)?.question ?? '',
    remaining: ONBOARDING_STEPS.slice(index + 1).map((step) => step.id),
    answers: state.answers,
    done: state.currentStep === 'done',
  };
};

const ensureStateDir = (stateDir: string): void => {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  chmodSync(stateDir, 0o700);
};

const onboardingFilePath = (stateDir: string): string => join(stateDir, ONBOARDING_FILE);

const loadState = (stateDir: string): OnboardingState => {
  const path = onboardingFilePath(stateDir);
  if (!existsSync(path)) return freshState();
  const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (typeof parsed !== 'object' || parsed === null) return freshState();
  const record = parsed as Record<string, unknown>;
  if (typeof record.currentStep !== 'string') return freshState();
  if (typeof record.answers !== 'object' || record.answers === null) return freshState();
  return { currentStep: record.currentStep as OnboardingStepId, answers: record.answers as Record<string, string> };
};

const saveState = (stateDir: string, state: OnboardingState): void => {
  ensureStateDir(stateDir);
  const path = onboardingFilePath(stateDir);
  writeFileSync(path, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
  chmodSync(path, 0o600);
};

export const isStateDirWritable = (stateDir: string): boolean => {
  try {
    if (!existsSync(stateDir)) mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    accessSync(stateDir, constants.W_OK);
    return true;
  } catch {
    return false;
  }
};

export type OnboardingAnswerResult = { ok: true; view: OnboardingView } | { ok: false; error: string };

// #1325: starting again carries on where it stopped; only a reset clears the answers.
export const onboardingStart = (stateDir: string): OnboardingView => {
  if (existsSync(onboardingFilePath(stateDir))) {
    try {
      const saved = loadState(stateDir);
      if (stepById(saved.currentStep) !== undefined) return createView(saved);
    } catch {
      // a damaged file: start from the first question
    }
  }
  const state = freshState();
  saveState(stateDir, state);
  return createView(state);
};

export const onboardingReset = (stateDir: string): OnboardingView => {
  const state = freshState();
  saveState(stateDir, state);
  return createView(state);
};

export const onboardingStatus = (stateDir: string): OnboardingView => {
  return createView(loadState(stateDir));
};

export const onboardingAnswer = (stateDir: string, step: string, answer: string): OnboardingAnswerResult => {
  const state = loadState(stateDir);
  const stepDef = stepById(step);
  if (stepDef === undefined) return { ok: false, error: `Unknown step "${step}"` };
  if (step !== state.currentStep) return { ok: false, error: `Step "${step}" is not the current step` };
  if (stepDef.multi) {
    const ids = answer.split(',').map((id) => id.trim()).filter((id) => id !== '');
    if (ids.length === 0) return { ok: false, error: 'Answer must list at least one id' };
    for (const id of ids) {
      if (!stepDef.allowed.includes(id)) return { ok: false, error: `Unknown id "${id}" for step "${step}"` };
    }
    if (new Set(ids).size !== ids.length) return { ok: false, error: 'Duplicate ids are not allowed' };
    state.answers[step] = ids.join(',');
  } else {
    if (!stepDef.allowed.includes(answer)) return { ok: false, error: `Answer "${answer}" is not allowed for step "${step}"` };
    state.answers[step] = answer;
  }
  const index = stepIndex(state.currentStep);
  const next = ONBOARDING_STEPS[index + 1];
  state.currentStep = next === undefined ? 'done' : next.id;
  saveState(stateDir, state);
  return { ok: true, view: createView(state) };
};
