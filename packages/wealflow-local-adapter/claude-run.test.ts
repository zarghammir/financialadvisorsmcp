import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { CLAUDE_OCR_REQUEST_TIMEOUT_MS } from '../twenty-apps/wealflow-documents/src/ocr/read-page-text.ts';
import { claudeRunEnvironment, REMOVED_VARIABLES, RUN_TIMEOUT_MS } from './claude-run.ts';

describe('a claude run', () => {
  it('starts without any key, other endpoint, cloud switch or proxy', () => {
    const parent: Record<string, string | undefined> = { PATH: '/usr/bin', HOME: '/Users/someone', LANG: 'en_CA.UTF-8', UNSET: undefined };
    for (const name of REMOVED_VARIABLES) {
      parent[name] = 'x';
      parent[name.toLowerCase()] = 'x';
    }
    parent.Https_Proxy = 'x';
    assert.deepEqual(claudeRunEnvironment(parent), { PATH: '/usr/bin', HOME: '/Users/someone', LANG: 'en_CA.UTF-8' });
  });

  it('removes every variable the owner named', () => {
    assert.deepEqual([...REMOVED_VARIABLES].sort(), [
      'ALL_PROXY',
      'ANTHROPIC_API_KEY',
      'ANTHROPIC_AUTH_TOKEN',
      'ANTHROPIC_BASE_URL',
      'ANTHROPIC_BEDROCK_BASE_URL',
      'ANTHROPIC_FOUNDRY_BASE_URL',
      'ANTHROPIC_VERTEX_BASE_URL',
      'CLAUDE_CODE_USE_BEDROCK',
      'CLAUDE_CODE_USE_FOUNDRY',
      'CLAUDE_CODE_USE_VERTEX',
      'HTTPS_PROXY',
      'HTTP_PROXY',
    ]);
  });

  it('drops every Foundry setting and any other endpoint, and keeps unrelated variables', () => {
    const parent = {
      PATH: '/bin',
      ANTHROPIC_FOUNDRY_API_KEY: 'x',
      ANTHROPIC_FOUNDRY_RESOURCE: 'x',
      anthropic_foundry_base_url: 'x',
      ANTHROPIC_SOMETHING_NEW_BASE_URL: 'x',
      ANTHROPIC_MODEL: 'sonnet',
      ANTHROPIC_SMALL_FAST_MODEL: 'haiku',
      ANTHROPIC_BASE_URL_NOTE: 'kept',
      MY_ANTHROPIC_FOUNDRY_NOTE: 'kept',
      CLAUDE_CONFIG_DIR: '/Users/someone/.claude',
    };
    assert.deepEqual(claudeRunEnvironment(parent), {
      PATH: '/bin',
      ANTHROPIC_MODEL: 'sonnet',
      ANTHROPIC_SMALL_FAST_MODEL: 'haiku',
      ANTHROPIC_BASE_URL_NOTE: 'kept',
      MY_ANTHROPIC_FOUNDRY_NOTE: 'kept',
      CLAUDE_CONFIG_DIR: '/Users/someone/.claude',
    });
  });

  it('does not change the environment it copies', () => {
    const parent = { PATH: '/bin', ANTHROPIC_API_KEY: 'x' };
    claudeRunEnvironment(parent);
    assert.deepEqual(parent, { PATH: '/bin', ANTHROPIC_API_KEY: 'x' });
  });

  it('gives up on a run before the app gives up on the page', () => {
    assert.ok(RUN_TIMEOUT_MS < CLAUDE_OCR_REQUEST_TIMEOUT_MS);
  });
});
