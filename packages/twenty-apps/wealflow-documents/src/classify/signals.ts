// GENERATED from main 9fe74ef82 apps/api/wealflow/pipeline/classify/rules.py (rules-v1.5):
// every phrase, weight and guard in main's order. Never edit by hand: a test holds it to
// main-signals.json, dumped from main's own SIGNALS. Main's comments say why each one is there.
import { type Signal } from './signal.ts';

export const TFSA_NAME: readonly string[] = ['tax-free savings account', 'tax free savings account', "compte d'epargne libre"];
export const APPLYING: readonly string[] = ['application for disability', 'application for critical illness', 'application for life insurance', 'application for insurance', "proposition d'assurance", 'insurance application', "demande d'assurance"];
export const OTHER_COVER: readonly string[] = ['critical illness', 'maladies graves', 'disability', 'invalidite'];
export const NOT_A_COMPANY_REPORT: readonly string[] = ['frais', 'charges', 'compensation', 'remuneration', 'rendement', 'performance', 'fund', 'fonds'];
export const APPLICATION_TITLE: readonly string[] = ['application', 'demande', 'proposition'];
export const LIVING_WILL: readonly string[] = ['living will'];
export const PERSONAL_FS: readonly string[] = ['personal financial statement', 'personal financial statements'];
export const CHECKLIST: readonly string[] = ['checklist', 'check list', 'liste de verification'];
export const GIFI_TITLE: readonly string[] = ['gifi', 'ifgr', 'schedule 100', 'schedule 125', 'annexe 100', 'annexe 125'];
export const ILLUSTRATION_MARKS: readonly string[] = ['illustration summary', 'illustrated values', 'prepared for'];
export const NOT_AN_INVESTMENT_ACCOUNT: readonly string[] = ['canada revenue agency', 'agence du revenu du canada', 'chequing account', 'compte cheques', 'savings account', "compte d'epargne", 'bank statement', 'releve bancaire'];

type Guards = Partial<Omit<Signal, 'label' | 'phrase' | 'weight'>>;

const s = (label: string, weight: number, phrases: readonly string[], guards: Guards = {}): Signal[] =>
  phrases.map((phrase) => ({
    label,
    phrase,
    weight,
    titleOnly: guards.titleOnly ?? false,
    unlessTitle: guards.unlessTitle ?? [],
    ifTitle: guards.ifTitle ?? [],
    partOf: guards.partOf ?? [],
    lineStart: guards.lineStart ?? false,
    unlessAny: guards.unlessAny ?? [],
    illustrated: guards.illustrated ?? null,
  }));

export const SIGNALS: readonly Signal[] = [
  ...s('personal_tax.t4_slip', 5, ['statement of remuneration paid', 'etat de la remuneration payee']),
  ...s('personal_tax.t4_slip', 3, ['t4'], { titleOnly: true }),
  ...s('personal_tax.other_tax_slip', 5, ['statement of investment income', 'etat des revenus de placement', 'statement of trust income', 'statement of pension, retirement, annuity, and other income']),
  ...s('personal_tax.other_tax_slip', 3, ['t5', 't3', 't4a', 't5008', 'rl-3'], { titleOnly: true }),
  ...s('personal_tax.t1_return', 5, ['income tax and benefit return', 'declaration de revenus et de prestations']),
  ...s('personal_tax.t1_return', 4, ['t1 general', 't1 generale', 't1 summary', 'sommaire t1', 't1 return']),
  ...s('personal_tax.notice_of_assessment', 6, ['notice of assessment', 'avis de cotisation', 'notice of reassessment', 'avis de nouvelle cotisation']),
  ...s('personal_tax.notice_of_assessment', 3, ['we assessed your', 'balance from this assessment']),
  ...s('personal_tax.notice_of_assessment', 2, ['explanation of changes']),
  ...s('personal_tax.notice_of_assessment', 1.5, ['notice details']),
  ...s('personal_tax.notice_of_assessment', 1, ['date issued']),
  ...s('bank.chequing_statement', 4, ['chequing account', 'compte cheques', 'chequing statement']),
  ...s('bank.chequing_statement', 2, ['bank statement', 'releve bancaire']),
  ...s('bank.savings_statement', 4, ['savings account', "compte d'epargne", 'high interest savings'], { partOf: TFSA_NAME }),
  ...s('bank.savings_statement', 2, ['bank statement', 'releve bancaire']),
  ...s('bank.savings_statement', 4, ['savings statement', "releve d'epargne"], { partOf: TFSA_NAME }),
  ...s('investment.statement', 5, ['investment statement', 'releve de placements', 'rrsp statement', 'tfsa statement', 'resp statement', 'rrif statement', 'releve reer', 'releve celi', 'releve reee', 'releve ferr']),
  ...s('investment.statement', 2, ['your holdings', 'vos placements', 'market value', 'valeur marchande']),
  ...s('investment.statement', 5, ['guaranteed investment certificate', 'certificat de placement garanti']),
  ...s('investment.statement', 3, ['gic', 'cpg'], { titleOnly: true }),
  ...s('investment.statement', 2, ['maturity date']),
  ...s('investment.statement', 4, ['statement of account'], { unlessAny: NOT_AN_INVESTMENT_ACCOUNT }),
  ...s('investment.account_opening_form', 5, ['new account application', 'account opening', 'ouverture de compte', 'know your client', 'connaissance du client', 'account application', 'family application', 'investment application']),
  ...s('investment.account_opening_form', 2, ['family plan']),
  ...s('investment.account_opening_form', 4, ['registered education savings plan'], { ifTitle: APPLICATION_TITLE }),
  ...s('insurance.policy_life', 4, ['policy contract', "contrat d'assurance"], { unlessTitle: APPLYING }),
  ...s('insurance.policy_life', 4, ['annual policy statement', 'releve annuel de la police'], { unlessTitle: OTHER_COVER }),
  ...s('insurance.policy_life', 2, ['life insurance', 'assurance vie', 'beneficiary designation', 'designation de beneficiaire', 'death benefit', 'prestation de deces', 'face amount'], { illustrated: false }),
  ...s('insurance.illustration', 5, ['illustration'], { illustrated: true }),
  ...s('insurance.illustration', 2, ['not guaranteed', 'illustrated values'], { illustrated: true }),
  ...s('insurance.in_force_summary', 4, ['in-force', 'inforce', 'in force', 'en vigueur'], { titleOnly: true }),
  ...s('insurance.in_force_summary', 4, ['policy summary', 'sommaire de la police']),
  ...s('insurance.in_force_summary', 3, ['policy details', 'details de la police']),
  ...s('insurance.in_force_summary', 1, ['policy anniversary', 'anniversaire de la police']),
  ...s('insurance.policy_critical_illness', 6, ['critical illness', 'maladies graves'], { unlessTitle: APPLYING }),
  ...s('insurance.policy_disability', 6, ['disability insurance', 'assurance invalidite', 'disability income'], { unlessTitle: APPLYING }),
  ...s('insurance.policy_disability', 4, ['elimination period'], { unlessTitle: APPLYING }),
  ...s('insurance.application', 6, ['application for life insurance', 'application for insurance', "proposition d'assurance", 'application for disability', 'application for critical illness', 'insurance application', "demande d'assurance"]),
  ...s('insurance.application', 3, ['proposed insured', 'assure propose']),
  ...s('corporate.record', 6, ['articles of incorporation', 'statuts constitutifs', 'register of directors', 'registre des administrateurs', 'minute book', 'livre des proces-verbaux', 'notice of articles', 'central securities register']),
  ...s('corporate.record', 4, ['annual return', 'declaration annuelle', 'share register', 'registre des actions', 'securities register']),
  ...s('corporate.record', 4, ['rapport annuel'], { unlessTitle: NOT_A_COMPANY_REPORT }),
  ...s('corporate.record', 3, ['bc registries', 'business corporations act']),
  ...s('corporate.record', 2, ['annual report'], { unlessTitle: NOT_A_COMPANY_REPORT }),
  ...s('corporate.financial_statement', 5, ['balance sheet', 'statement of financial position', 'etat de la situation financiere', 'notes to the financial statements', 'etats financiers', 'notice to reader', 'avis au lecteur', 'compilation engagement report'], { unlessTitle: GIFI_TITLE }),
  ...s('corporate.financial_statement', 5, ['financial statements'], { unlessTitle: GIFI_TITLE, partOf: PERSONAL_FS }),
  ...s('corporate.financial_statement', 3, ['income statement', 'etat des resultats', 'retained earnings', 'statement of operations'], { unlessTitle: GIFI_TITLE }),
  ...s('corporate.t2_return', 6, ['t2 corporation income tax return', 'declaration de revenus des societes', 't2 short return']),
  ...s('corporate.t2_return', 3, ['gifi', 'ifgr'], { titleOnly: true }),
  ...s('corporate.t2_return', 4, ['general index of financial information', 'index general des renseignements financiers']),
  ...s('corporate.t2_return', 3, ['schedule 100', 'schedule 125', 'annexe 100', 'annexe 125']),
  ...s('corporate.t2_schedule_50', 4, ['schedule 50', 'annexe 50', 'shareholder information', 'renseignements sur les actionnaires']),
  ...s('corporate.org_chart', 6, ['organization chart', 'organizational chart', 'organigramme', 'corporate structure chart', 'corporate structure']),
  ...s('corporate.org_chart', 4, ['intercorporate relationships']),
  ...s('estate_trust.will', 7, ['last will and testament']),
  ...s('estate_trust.will', 4, ['testament'], { titleOnly: true }),
  ...s('estate_trust.will', 1.5, ['will'], { titleOnly: true, partOf: LIVING_WILL, lineStart: true }),
  ...s('estate_trust.will', 2, ['executor', 'liquidateur de la succession']),
  ...s('estate_trust.power_of_attorney', 6, ['power of attorney', 'procuration', 'mandat de protection', "mandat de protection en cas d'inaptitude"]),
  ...s('estate_trust.trust_deed', 6, ['trust deed', 'acte de fiducie', 'declaration of trust']),
  ...s('estate_trust.trust_deed', 2, ['settlor', 'constituant', 'trustees', 'fiduciaires']),
  ...s('net_worth.statement', 6, ['statement of net worth', 'net worth statement', 'etat de la valeur nette', 'bilan personnel']),
  ...s('net_worth.statement', 3, ['net worth', 'valeur nette']),
  ...s('net_worth.statement', 5, ['personal finances']),
  ...s('mortgage.statement', 6, ['mortgage statement', 'releve hypothecaire']),
  ...s('mortgage.statement', 2, ['amortization period', "periode d'amortissement"]),
  ...s('mortgage.renewal_notice', 6, ['mortgage renewal', 'renouvellement hypothecaire']),
  ...s('mortgage.renewal_notice', 2, ['renewal', 'renouvellement'], { ifTitle: ['mortgage', 'hypothecaire', 'hypotheque'] }),
];
