import { maskDeep } from './mask.ts';
import { FEATURES, GUIDELINES } from './features.ts';
import { onboardingAnswer, onboardingStart, onboardingStatus } from './onboarding.ts';
import type { CrmClient } from './crm.ts';
import type { ProviderCheck } from './provider.ts';
import type { WealFlowConfig } from './config.ts';

export class ToolError extends Error {}

export type ServerContext = {
  config: WealFlowConfig;
  stateDir: string;
  crm: CrmClient;
  checkProvider: () => Promise<ProviderCheck>;
  isStateDirWritable: () => boolean;
};

export type ToolInputProperty = { type: 'string'; description: string };

export type ToolInputSchema = {
  type: 'object';
  properties: Record<string, ToolInputProperty>;
  required?: readonly string[];
};

export type ToolDefinition = {
  name: string;
  description: string;
  inputSchema: ToolInputSchema;
};

export type ToolHandler = (args: Record<string, unknown>, context: ServerContext) => unknown | Promise<unknown>;

export type ToolResult = {
  content: Array<{ type: string; text: string }>;
};

const isUrlReachable = async (url: string): Promise<boolean> => {
  try {
    await fetch(url, { signal: AbortSignal.timeout(2000) });
    return true;
  } catch {
    return false;
  }
};

const requireStringArg = (args: Record<string, unknown>, name: string): string => {
  const value = args[name];
  if (typeof value !== 'string') throw new ToolError(`Missing or invalid argument "${name}"`);
  return value;
};

const doctorResult = async (context: ServerContext): Promise<Record<string, unknown>> => {
  const provider = await context.checkProvider();
  return {
    crmUrl: context.config.apiUrl,
    crmReachable: await isUrlReachable(context.config.apiUrl),
    apiKey: context.config.apiKey !== undefined ? 'set' : 'missing',
    provider: provider.provider,
    providerReachable: provider.reachable,
    stateDirWritable: context.isStateDirWritable(),
  };
};

const onboardingStartHandler = (_args: Record<string, unknown>, context: ServerContext) => {
  return onboardingStart(context.stateDir);
};

const onboardingStatusHandler = (_args: Record<string, unknown>, context: ServerContext) => {
  return onboardingStatus(context.stateDir);
};

const onboardingAnswerHandler = (args: Record<string, unknown>, context: ServerContext) => {
  const step = requireStringArg(args, 'step');
  const answer = requireStringArg(args, 'answer');
  const result = onboardingAnswer(context.stateDir, step, answer);
  if (!result.ok) throw new ToolError(result.error);
  return result.view;
};

const doctorHandler = async (_args: Record<string, unknown>, context: ServerContext) => {
  return doctorResult(context);
};

const listFeaturesHandler = (_args: Record<string, unknown>, _context: ServerContext) => {
  return { features: FEATURES };
};

const guidelinesHandler = (_args: Record<string, unknown>, _context: ServerContext) => {
  return { guidelines: GUIDELINES };
};

const findClientHandler = async (args: Record<string, unknown>, context: ServerContext) => {
  const query = requireStringArg(args, 'query');
  const clients = await context.crm.findClients(query);
  return { clients };
};

const documentStatusHandler = async (args: Record<string, unknown>, context: ServerContext) => {
  const clientId = requireStringArg(args, 'clientId');
  return context.crm.documentCounts(clientId);
};

const whatNeedsMeHandler = async (_args: Record<string, unknown>, context: ServerContext) => {
  return context.crm.overview();
};

const uploadHelpHandler = (_args: Record<string, unknown>, _context: ServerContext) => {
  return { message: 'Files are uploaded through the WealFlow website upload widget. A chat upload link is planned in #1279 P5.' };
};

export const TOOLS: readonly ToolDefinition[] = [
  {
    name: 'onboarding_start',
    description: 'Reset or resume onboarding and return the first question.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'onboarding_status',
    description: 'Where the user is and what is left in the onboarding.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'onboarding_answer',
    description: 'Store an onboarding answer and return the next question.',
    inputSchema: {
      type: 'object',
      properties: {
        step: { type: 'string', description: 'The step id to answer.' },
        answer: { type: 'string', description: 'The answer for the step.' },
      },
      required: ['step', 'answer'],
    },
  },
  {
    name: 'doctor',
    description: 'Check the CRM URL, API key, model provider and state dir.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'list_features',
    description: 'List the available features and their status.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'guidelines',
    description: 'Read the rules that the server follows.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'find_client',
    description: 'Search people by name.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Name (or part of a name) to search for.' } },
      required: ['query'],
    },
  },
  {
    name: 'document_status',
    description: 'Count documents by status for one client.',
    inputSchema: {
      type: 'object',
      properties: { clientId: { type: 'string', description: 'The client id.' } },
      required: ['clientId'],
    },
  },
  {
    name: 'what_needs_me',
    description: 'Totals of documents ready for check and facts waiting, plus a news line.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'upload_help',
    description: 'How to upload files to WealFlow.',
    inputSchema: { type: 'object', properties: {} },
  },
];

const TOOL_HANDLERS: Record<string, ToolHandler> = {
  onboarding_start: onboardingStartHandler,
  onboarding_status: onboardingStatusHandler,
  onboarding_answer: onboardingAnswerHandler,
  doctor: doctorHandler,
  list_features: listFeaturesHandler,
  guidelines: guidelinesHandler,
  find_client: findClientHandler,
  document_status: documentStatusHandler,
  what_needs_me: whatNeedsMeHandler,
  upload_help: uploadHelpHandler,
};

export const handleToolCall = async (name: string, args: Record<string, unknown>, context: ServerContext): Promise<ToolResult> => {
  const handler = TOOL_HANDLERS[name];
  if (handler === undefined) throw new ToolError(`Unknown tool "${name}"`);
  const payload = await handler(args, context);
  return { content: [{ type: 'text', text: JSON.stringify(maskDeep(payload)) }] };
};
