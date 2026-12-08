// Mistral's key is a secret WORKSPACE app variable, never server env: Twenty hands a function only
// an allowlist of the server's env plus the app's variables, and a server-env MISTRAL_API_KEY also
// turns on Twenty's own Mistral models, outside the SIN gate (#639; README, "Mistral key").

export const MISTRAL_KEY_VARIABLE = 'MISTRAL_API_KEY';

// The SDK's TEXT enum is passed in so these tests run without the SDK installed.
export const buildProviderKeyApplicationVariables = <TTextType extends string>(
  textType: TTextType,
) => ({
  [MISTRAL_KEY_VARIABLE]: {
    universalIdentifier: 'b639d001-7f3a-4c2d-8e1f-639000000301',
    label: 'Mistral API key',
    description:
      'The key for reading pages and values with Mistral. Only the app’s functions can read it.',
    type: textType,
    scope: 'WORKSPACE' as const,
    isSecret: true as const,
  },
  // The same two names as MODEL_PROVIDER_VARIABLE and CLAUDE_ADAPTER_KEY_VARIABLE in destinations.ts
  // (written out here: that file imports this one).
  WEALFLOW_MODEL_PROVIDER: {
    universalIdentifier: 'b639d002-7f3a-4c2d-8e1f-639000000302',
    label: 'Model provider',
    description:
      'Empty uses Mistral with its key above. claude-local uses your own Claude through the local adapter (packages/wealflow-local-adapter/claude-adapter.ts).',
    type: textType,
    scope: 'WORKSPACE' as const,
    isSecret: false as const,
    value: '',
  },
  WEALFLOW_CLAUDE_ADAPTER_KEY: {
    universalIdentifier: 'b639d003-7f3a-4c2d-8e1f-639000000303',
    label: 'Local Claude adapter secret',
    description:
      'The text in ~/.wealflow-reader/claude-adapter-secret. Only the app’s functions can read it.',
    type: textType,
    scope: 'WORKSPACE' as const,
    isSecret: true as const,
  },
});
