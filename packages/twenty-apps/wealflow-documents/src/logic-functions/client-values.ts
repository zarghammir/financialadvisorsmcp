import { defineLogicFunction } from 'twenty-sdk/define';

import { clientValuesTool } from 'src/client-values/twenty-client-values';

// Offered to Twenty's AI chat as app_client_values; the client-values skill tells it how to cite them.
export default defineLogicFunction({
  universalIdentifier: 'dd0930a6-d1e2-4bd0-b968-f6f9cc5c1d46',
  name: 'client-values',
  // description:
  //   "Reads a person's reviewed tax values (approved or edited by an advisor), each with its year, document, page and box, and ready-made [[record:...]] chips to cite. Pending values are only counted, never returned.",
  // #1256
  // description:
  //   "Reads a person's (or a company's) reviewed tax values (approved or edited by an advisor), each with its year, its form's tax year, document, page, source (filed T1, filed T2 or assessed NOA) and ready-made [[record:...]] chips to cite. For a field asked, it also says when it is blank, unreadable, not checked yet, on a page not read, or not on any document, and which other years hold it. Values not yet checked are never returned.",
  // wf-chat-words-1125: the whole file's waiting count, the documents on file, and the file of each value
  description:
    "Reads a person's (or a company's) reviewed tax values (approved or edited by an advisor), each with its year, its form's tax year, document, file, page, source (filed T1, filed T2 or assessed NOA) and ready-made [[record:...]] chips to cite. For a field asked, it also says when it is blank, unreadable, not checked yet, on a page not read, or not on any document, and which other years hold it. It counts the values still waiting for review across the client's whole file (pendingOnFileCount, pendingSay) and lists the documents on file with their review state. Values not yet checked are never returned.",
  timeoutSeconds: 30,
  handler: clientValuesTool,
  toolTriggerSettings: {
    inputSchema: {
      type: 'object',
      properties: {
        // personId: { type: 'string', description: 'The person record id (find the person first).' },
        personId: { type: 'string', description: 'The person record id (find the person first). Give this or companyId.' },
        // #1256 (stretch)
        companyId: { type: 'string', description: 'The company record id, for a company\'s T2 values (find the company first). Only when no personId is given.' },
        // field: { type: 'string', description: 'Optional: a line number or words, such as "total income".' },
        field: { type: 'string', description: 'Optional: a line number or the words asked, such as "total income", "15000" or "RRSP room".' },
        // year: { type: 'integer', description: 'Optional: the tax year.' },
        year: { type: 'integer', description: 'Optional: the year the value is for. The RRSP limit on a 2024 notice is for 2025.' },
      },
      // required: ['personId'],
      // #1256 (stretch): a person or a company, so neither is required; the tool refuses when neither is given
    },
  },
});
