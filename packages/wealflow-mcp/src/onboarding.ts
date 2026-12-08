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

export const ONBOARDING_STEPS: readonly OnboardingStep[] = [
  { id: 'welcome', question: 'Welcome to WealFlow. Say "yes" to start.', allowed: ['yes'], multi: false },
  { id: 'connect_crm', question: 'Is the WealFlow CRM reachable at WEALFLOW_API_URL with WEALFLOW_API_KEY set?', allowed: ['yes', 'no'], multi: false },
  { id: 'choose_provider', question: 'Which AI provider should the chat use?', allowed: ['claude-local', 'codex-local', 'openai-compatible'], multi: false },
  { id: 'choose_features', question: 'Which features do you want? Separate ids with commas.', allowed: FEATURES.map((feature) => feature.id), multi: true },
  { id: 'choose_documents', question: 'Which document families do you want? Separate ids with commas.', allowed: ['T1', 'T2', 'NOA', 'CRA_ACCOUNT_STATEMENT', 'CORPORATE_FINANCIALS', 'TAX_FORM'], multi: true },
  { id: 'guidelines', question: 'Did you read and accept the guidelines?', allowed: ['yes'], multi: false },
  { id: 'first_check', question: 'Do you want to run the first check now?', allowed: ['yes', 'no'], multi: false },
  { id: 'done', question: 'Onboarding is complete.', allowed: [], multi: false },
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

export const onboardingStart = (stateDir: string): OnboardingView => {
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
