import { spawn } from 'node:child_process';

import type { ModelProvider, WealFlowConfig } from './config.ts';

export type ProviderCheck = {
  provider: ModelProvider;
  reachable: boolean;
  detail: string;
};

const PROVIDER_CHECK_TIMEOUT_MS = 2000;

type Reachability = { reachable: boolean; detail: string };

const checkClaudeLocal = async (port: number): Promise<Reachability> => {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/`, {
      signal: AbortSignal.timeout(PROVIDER_CHECK_TIMEOUT_MS),
    });
    return { reachable: true, detail: `HTTP ${response.status}` };
  } catch {
    return { reachable: false, detail: 'connection failed or timed out' };
  }
};

const checkCodexLocal = (): Promise<Reachability> => {
  return new Promise((resolve) => {
    const child = spawn('codex', ['--version'], { stdio: 'ignore' });
    child.on('error', () => resolve({ reachable: false, detail: 'codex not found' }));
    child.on('close', (code) => resolve({ reachable: code === 0, detail: `codex --version exited with code ${code}` }));
  });
};

const checkOpenAiCompatible = async (baseUrl: string, apiKey: string | undefined): Promise<Reachability> => {
  try {
    const headers: Record<string, string> = {};
    if (apiKey !== undefined) headers.Authorization = `Bearer ${apiKey}`;
    const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/models`, {
      headers,
      signal: AbortSignal.timeout(PROVIDER_CHECK_TIMEOUT_MS),
    });
    return { reachable: true, detail: `HTTP ${response.status}` };
  } catch {
    return { reachable: false, detail: 'connection failed or timed out' };
  }
};

export const checkProvider = async (config: WealFlowConfig): Promise<ProviderCheck> => {
  if (config.modelProvider === 'claude-local') {
    const result = await checkClaudeLocal(config.claudeAdapterPort);
    return { provider: config.modelProvider, reachable: result.reachable, detail: result.detail };
  }
  if (config.modelProvider === 'codex-local') {
    const result = await checkCodexLocal();
    return { provider: config.modelProvider, reachable: result.reachable, detail: result.detail };
  }
  const result = await checkOpenAiCompatible(config.modelBaseUrl, config.modelApiKey);
  return { provider: config.modelProvider, reachable: result.reachable, detail: result.detail };
};
