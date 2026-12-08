// Main's document labels (classify/labels.py, taxonomy v1.1): the rules sort into these; only five
// of them name a family this app reads (family.ts).
export const TAXONOMY_VERSION = 'v1.1';

export type Label = { id: string; category: string };

export const LABELS: readonly Label[] = [
  { id: 'personal_tax.t1_return', category: 'personal_tax' },
  { id: 'personal_tax.notice_of_assessment', category: 'personal_tax' },
  { id: 'personal_tax.t4_slip', category: 'personal_tax' },
  { id: 'personal_tax.other_tax_slip', category: 'personal_tax' },
  { id: 'bank.chequing_statement', category: 'bank' },
  { id: 'bank.savings_statement', category: 'bank' },
  { id: 'investment.statement', category: 'investment' },
  { id: 'investment.account_opening_form', category: 'investment' },
  { id: 'insurance.policy_life', category: 'insurance' },
  { id: 'insurance.policy_critical_illness', category: 'insurance' },
  { id: 'insurance.policy_disability', category: 'insurance' },
  { id: 'insurance.application', category: 'insurance' },
  { id: 'corporate.record', category: 'corporate' },
  { id: 'corporate.financial_statement', category: 'corporate' },
  { id: 'corporate.org_chart', category: 'corporate' },
  { id: 'estate_trust.will', category: 'estate_trust' },
  { id: 'estate_trust.power_of_attorney', category: 'estate_trust' },
  { id: 'estate_trust.trust_deed', category: 'estate_trust' },
  { id: 'net_worth.statement', category: 'net_worth' },
  { id: 'mortgage.statement', category: 'mortgage' },
  { id: 'mortgage.renewal_notice', category: 'mortgage' },
  { id: 'corporate.t2_return', category: 'corporate' },
  { id: 'corporate.t2_schedule_50', category: 'corporate' },
  { id: 'insurance.illustration', category: 'insurance' },
  { id: 'insurance.in_force_summary', category: 'insurance' },
  { id: 'unknown', category: 'unknown' },
];

export const LABEL_IDS: ReadonlySet<string> = new Set(LABELS.map((label) => label.id));
