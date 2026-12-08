import { homedir } from 'node:os';
import { join } from 'node:path';

export type ModelProvider = 'claude-local' | 'codex-local' | 'openai-compatible';

export type WealFlowConfig = {
  apiUrl: string;
  apiKey: string | undefined;
  modelProvider: ModelProvider;
  claudeAdapterPort: number;
  modelBaseUrl: string;
  modelApiKey: string | undefined;
  modelName: string | undefined;
  stateDir: string;
};

const DEFAULT_API_URL = 'http://localhost:3000';
const DEFAULT_MODEL_BASE_URL = 'http://127.0.0.1:8317/v1';
const DEFAULT_STATE_DIR = join(homedir(), '.wealflow-mcp');
const DEFAULT_CLAUDE_ADAPTER_PORT = 3499;

const isModelProvider = (value: string | undefined): value is ModelProvider => {
  return value === 'claude-local' || value === 'codex-local' || value === 'openai-compatible';
};

const parsePort = (value: string | undefined): number => {
  if (value === undefined) return DEFAULT_CLAUDE_ADAPTER_PORT;
  const port = Number.parseInt(value, 10);
  return Number.isNaN(port) ? DEFAULT_CLAUDE_ADAPTER_PORT : port;
};

const envValue = (name: string): string | undefined => {
  const value = process.env[name];
  return value !== undefined && value !== '' ? value : undefined;
};

export const loadConfig = (): WealFlowConfig => {
  const modelProvider = envValue('WEALFLOW_MODEL_PROVIDER');
  return {
    apiUrl: envValue('WEALFLOW_API_URL') ?? DEFAULT_API_URL,
    apiKey: envValue('WEALFLOW_API_KEY'),
    modelProvider: isModelProvider(modelProvider) ? modelProvider : 'claude-local',
    claudeAdapterPort: parsePort(process.env.WEALFLOW_CLAUDE_ADAPTER_PORT),
    modelBaseUrl: envValue('WEALFLOW_MODEL_BASE_URL') ?? DEFAULT_MODEL_BASE_URL,
    modelApiKey: envValue('WEALFLOW_MODEL_API_KEY'),
    modelName: envValue('WEALFLOW_MODEL_NAME'),
    stateDir: envValue('WEALFLOW_STATE_DIR') ?? DEFAULT_STATE_DIR,
  };
};
