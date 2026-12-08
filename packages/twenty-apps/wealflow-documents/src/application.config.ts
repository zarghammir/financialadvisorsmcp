import { defineApplication, FieldType } from 'twenty-sdk/define';
import { buildExtractApplicationVariables } from './extract/extract-config.ts';
import { buildIntakeApplicationVariables } from './intake/intake-limits.ts';
import { buildOcrApplicationVariables } from './ocr/ocr-price.ts';
import { buildProviderKeyApplicationVariables } from './sin-gate/provider-key.ts';
import { buildSpendApplicationVariables } from './sin-gate/spend-config.ts';
import { buildReaderApplicationVariables } from './sin-gate/reader-variables.ts';
import { REVIEW_SEAL_KEY_VARIABLE_NAME } from './review/review-seal.ts';
import { DEFAULT_ROLE_UNIVERSAL_IDENTIFIER } from './roles/default.role';

export const APPLICATION_UNIVERSAL_IDENTIFIER =
  'b511a001-7f3a-4c2d-8e1f-511000000001';

export default defineApplication({
  universalIdentifier: APPLICATION_UNIVERSAL_IDENTIFIER,
  displayName: 'WealFlow Documents',
  description:
    'Stores uploaded tax and financial documents plus extracted facts per person.',
  defaultRoleUniversalIdentifier: DEFAULT_ROLE_UNIVERSAL_IDENTIFIER,
  applicationVariables: {
    ...buildIntakeApplicationVariables(FieldType.NUMBER),
    ...buildSpendApplicationVariables(FieldType.NUMBER),
    ...buildReaderApplicationVariables(FieldType.TEXT),
    ...buildProviderKeyApplicationVariables(FieldType.TEXT),
    ...buildOcrApplicationVariables(FieldType.NUMBER),
    ...buildExtractApplicationVariables(FieldType.TEXT, FieldType.NUMBER),
    // WORKSPACE scope: a person's own value would let them seal their own stamps.
    [REVIEW_SEAL_KEY_VARIABLE_NAME]: {
      universalIdentifier: 'b530a001-7f3a-4c2d-8e1f-530000000001',
      label: 'Review seal key',
      description:
        'At least 32 random characters. Seals who decided a fact and when. A new key makes every earlier decision count as unreviewed.',
      scope: 'WORKSPACE' as const,
      isSecret: true,
    },
  },
});
