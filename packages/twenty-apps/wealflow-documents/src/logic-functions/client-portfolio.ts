import { defineLogicFunction } from 'twenty-sdk/define';

import { clientPortfolioTool } from 'src/client-values/twenty-client-portfolio';

// Offered to Twenty's AI chat as app_client_portfolio; the client-portfolio skill tells it how to use it.
export default defineLogicFunction({
  universalIdentifier: 'a9120f1c-6b2e-4d77-9c31-5e8a0d4b7f12',
  name: 'client-portfolio',
  // description:
  //   'Ranks clients by one reviewed tax value, such as total income or a line number, for one year or each client\'s latest. Only values an advisor reviewed count. Each row has the client, the value, its year and chips to open the client, the value and its document. Pending values are only counted.',
  // #1256
  description:
    'Ranks clients by one reviewed tax value, such as total income or a line number, for one year or each client\'s latest. Only values an advisor reviewed count. A filed (T1, T2) and an assessed (NOA) value are separate rankings, never one number; each row names its ranking and source. Each row has the client, the value, its year and chips to open the client, the value and its document. Pending values are only counted.',
  timeoutSeconds: 60,
  handler: clientPortfolioTool,
  toolTriggerSettings: {
    inputSchema: {
      type: 'object',
      properties: {
        field: { type: 'string', description: 'The value to compare: a line number or words, such as "total income" or "15000".' },
        year: { type: 'integer', description: 'Optional: the tax year. Without it each client\'s latest year is used.' },
        order: { type: 'string', enum: ['highest', 'lowest'], description: 'Which end to list first. Default highest.' },
        limit: { type: 'integer', description: 'How many clients to list. Default 10, at most 25.' },
      },
      required: ['field'],
    },
  },
});
