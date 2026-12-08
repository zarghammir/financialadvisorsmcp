import { defineSkill } from 'twenty-sdk/define';

export default defineSkill({
  universalIdentifier: 'c47e2b90-3d15-4a8f-b6e2-0f9a71d58c33',
  name: 'client-portfolio',
  label: 'Compare clients',
  description: 'Answer questions across clients, such as who has the highest income, from reviewed values only, citing each one.',
  icon: 'IconUsers',
  content: [
    'For a question that compares clients (who earns the most, who has the lowest income, how clients rank on a value), call app_client_portfolio with the value as field. Use the line number when you know it, for example 15000 for total income. Pass year only when one was asked.',
    'Say which value and which year you compared. Without a year, say that each client\'s latest reviewed year was used, and show the year beside each client.',
    // #1256
    'Rows come in rankings: each row\'s ranking names the value and its source (filed T1, filed T2 or assessed NOA), and rank counts within it. Show each ranking separately under its name. Never merge a filed and an assessed ranking, and never compare a filed value with an assessed one as if they were the same figure.',
    'Use only the rows it returns. Quote each client with its clientChip and each value with its factChip, copied exactly as given, so the advisor can open the client and the value behind the number. Add the documentChip when it helps.',
    'If it returns no rows, say exactly: "No reviewed value backs this." Do not answer from other records, from values that are not reviewed, or from memory, and do not guess.',
    'When pendingCount is above 0, say how many matching values are not yet reviewed and that they are not used. When allRead is false, say the ranking may be incomplete. When notNumeric is above 0, say how many values were skipped because they were not amounts.',
    'A value on a tax return is income reported by a client, not money the firm earns. If the question is about the firm\'s own revenue or profit per client, say that no fee or revenue data is stored here, and offer to rank clients by a reviewed value instead.',
    'For one client\'s own values, use the client-values skill. Never repeat, ask for or work out a social insurance number.',
  ].join('\n\n'),
});
