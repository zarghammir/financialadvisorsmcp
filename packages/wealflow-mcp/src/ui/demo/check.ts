// #1296 demo mode (WEALFLOW_MCP_DEMO=1): what Approve, Fix and (#1369) Reject on the Check values page change. Only this
// in-memory list, in this server process, until it stops. Never the CRM, never a file. The demo values themselves are
// the made-up Chen family's (ui/demo/client.ts).

export type DemoDecision = { status: 'APPROVED' | 'EDITED' | 'REJECTED'; editedValue: string | null };

const decisions = new Map<string, DemoDecision>();

export const demoDecisionFor = (factId: string): DemoDecision | undefined => decisions.get(factId);

export const recordDemoDecision = (factId: string, decision: DemoDecision): void => {
  decisions.set(factId, { ...decision });
};

// Tests start each run from the made-up values as read.
export const resetDemoDecisions = (): void => {
  decisions.clear();
};
