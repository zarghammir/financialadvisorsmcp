import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { LABELS } from '../labels.ts';
import { certainty, classify, type Classification, round3, RULES_VERSION, tokens } from '../rules.ts';
import { SIGNALS } from '../signals.ts';
import { documentPages, nearMissPage, titlePage } from './main-pages.ts';

// Main's test_classify_rules.py, ported test for test where it reads words: the corpus, PDF and
// OCR tests, the upload-slot flag and the human override are main's pipeline, not the rules.

const scoresOf = (result: Classification): string => JSON.stringify(result.scores);

// Held out in main (product ruling on WF-51): real Canadian form titles, each printed on a public form.
const REAL_TITLES: Record<string, string> = {
  'BMO INVESTORLINE PERSONAL ACCOUNT APPLICATION': 'investment.account_opening_form',
  'CREDENTIAL QTRADE SECURITIES INC. SELF-DIRECTED NEW ACCOUNT APPLICATION FORM': 'investment.account_opening_form',
  'RESP FAMILY APPLICATION Registered Education Savings Plan (RESP)': 'investment.account_opening_form',
  'Tax Free Savings Account Investment Application': 'investment.account_opening_form',
  'APPLICATION FOR DISABILITY INSURANCE': 'insurance.application',
  'APPLICATION FOR CRITICAL ILLNESS INSURANCE': 'insurance.application',
  "PROPOSITION D'ASSURANCE MALADIES GRAVES": 'insurance.application',
  'BC Company ANNUAL REPORT BUSINESS CORPORATIONS ACT': 'corporate.record',
  'Incorporation Application/Notice of Articles': 'corporate.record',
  'Form 1 Articles of Incorporation': 'corporate.record',
  'Formulaire 1 Statuts constitutifs': 'corporate.record',
  'Form 22 Annual Return': 'corporate.record',
  'Corporate Structure Intercorporate Relationships': 'corporate.org_chart',
  'NOTICE TO READER': 'corporate.financial_statement',
  'Compilation Engagement Report Statement of Financial Position': 'corporate.financial_statement',
  'Avis au lecteur Bilan État des résultats': 'corporate.financial_statement',
};

const HOLDINGS = ['Your holdings', 'Market value'];
const PLACEMENTS = ['Vos placements', 'Valeur marchande'];
const RESP_BODY = ['Registered Education Savings Plan', ...HOLDINGS];
// title -> body lines, label, exact: the label itself; otherwise that label or unknown, never another
const NEAR_MISSES: Record<string, [string[], string, boolean]> = {
  'Annual Report on Charges and Other Compensation': [[], 'investment.statement', false],
  'Rapport annuel sur les frais et autres formes de rémunération': [[], 'investment.statement', false],
  'Investment Performance Report': [HOLDINGS, 'investment.statement', false],
  'Rapport annuel sur le rendement': [PLACEMENTS, 'investment.statement', true],
  'Annual Management Report of Fund Performance': [[], 'investment.statement', false],
  'Rapport annuel de la direction sur le rendement du fonds': [[], 'investment.statement', false],
  'Registered Education Savings Plan Statement': [RESP_BODY, 'investment.statement', true],
  'RESP Account Statement': [RESP_BODY, 'investment.statement', true],
  'TFSA Savings Account Statement': [[], 'bank.savings_statement', true],
  'Tax-Free Savings Account Statement': [HOLDINGS, 'investment.statement', true],
  'CELI Relevé de placements': [PLACEMENTS, 'investment.statement', true],
  "Compte d'épargne libre d'impôt Relevé": [PLACEMENTS, 'investment.statement', false],
};

const SAMPLES: Record<string, [string[], string[]]> = {
  'personal_tax.t1_return': [
    ['T1 General 2024', 'Income Tax and Benefit Return'],
    ['T1 Générale 2024', 'Déclaration de revenus et de prestations'],
  ],
  'personal_tax.notice_of_assessment': [
    ['Notice of Assessment', 'Tax year 2024'],
    ['Avis de cotisation', "Année d'imposition 2024"],
  ],
  'personal_tax.t4_slip': [['T4 Statement of Remuneration Paid'], ['T4 État de la rémunération payée']],
  'personal_tax.other_tax_slip': [['T5 Statement of Investment Income'], ['T5 État des revenus de placement']],
  'bank.chequing_statement': [
    ['Chequing Account Statement', 'Opening balance'],
    ['Relevé de compte chèques', "Solde d'ouverture"],
  ],
  'bank.savings_statement': [
    ['High Interest Savings Account', 'Interest paid'],
    ["Relevé de compte d'épargne", 'Intérêts versés'],
  ],
  'investment.statement': [
    ['Investment Statement', 'Your holdings'],
    ['Relevé de placements', 'Vos placements'],
  ],
  'investment.account_opening_form': [
    ['New Account Application', 'Know Your Client information'],
    ['Ouverture de compte', 'Connaissance du client'],
  ],
  'insurance.policy_life': [
    ['Policy Contract', 'Life insurance', 'Beneficiary designation'],
    ["Contrat d'assurance", 'Assurance vie', 'Désignation de bénéficiaire'],
  ],
  'insurance.policy_critical_illness': [['Critical Illness Insurance Policy'], ["Police d'assurance maladies graves"]],
  'insurance.policy_disability': [['Disability Insurance Policy', 'Disability income benefit'], ["Police d'assurance invalidité"]],
  'insurance.application': [
    ['Application for Life Insurance', 'Proposed insured'],
    ["Proposition d'assurance", 'Assuré proposé'],
  ],
  'corporate.record': [['Articles of Incorporation'], ['Statuts constitutifs']],
  'corporate.financial_statement': [
    ['Balance Sheet', 'Notes to the financial statements'],
    ['États financiers', 'État de la situation financière'],
  ],
  'corporate.org_chart': [['Organization Chart'], ['Organigramme']],
  'estate_trust.will': [
    ['Last Will and Testament', 'I appoint my executor'],
    ['Testament', 'Liquidateur de la succession'],
  ],
  'estate_trust.power_of_attorney': [['Power of Attorney for Property'], ['Procuration générale']],
  'estate_trust.trust_deed': [
    ['Trust Deed', 'The settlor and the trustees'],
    ['Acte de fiducie', 'Le constituant et les fiduciaires'],
  ],
  'net_worth.statement': [
    ['Statement of Net Worth', 'Total assets'],
    ['État de la valeur nette', 'Actif total'],
  ],
  'mortgage.statement': [
    ['Annual Mortgage Statement', 'Principal balance'],
    ['Relevé hypothécaire annuel', 'Solde du capital'],
  ],
  'mortgage.renewal_notice': [
    ['Mortgage Renewal Notice', 'Your term ends'],
    ['Avis de renouvellement hypothécaire', 'Votre terme prend fin'],
  ],
  'corporate.t2_return': [
    ['T2 Corporation Income Tax Return', 'Identification'],
    ['T2 Déclaration de revenus des sociétés', 'Identification'],
  ],
  'corporate.t2_schedule_50': [
    ['Schedule 50', 'Shareholder Information'],
    ['Annexe 50', 'Renseignements sur les actionnaires'],
  ],
  'insurance.illustration': [
    ['Life Insurance Illustration', 'Values are not guaranteed'],
    ["Illustration de l'assurance vie", 'Prestation de décès'],
  ],
  'insurance.in_force_summary': [
    ['In-Force Policy Summary', 'Policy details'],
    ['Sommaire de la police en vigueur', 'Détails de la police'],
  ],
};

const sample = (lines: string[]) => classify(titlePage(lines[0], ...lines.slice(1)));

describe('rules classifier: main’s held-out titles and near misses', () => {
  for (const title of Object.keys(REAL_TITLES).sort()) {
    it(`sorts the real form title "${title}"`, () => {
      const words = title.split(/\s+/).map((text, index) => ({ id: `p1-w${index + 1}`, text, line: 'p1-l1', boxY: 0.05 }));
      const result = classify([{ pageNumber: 1, words }]);
      assert.deepEqual([result.label, result.confidence > 0.5], [REAL_TITLES[title], true], scoresOf(result));
    });
  }

  for (const title of Object.keys(NEAR_MISSES).sort()) {
    it(`never gives the near miss "${title}" another label`, () => {
      const [body, label, exact] = NEAR_MISSES[title];
      const result = classify(nearMissPage(title, body));
      assert.ok((exact ? [label] : [label, 'unknown']).includes(result.label), scoresOf(result));
    });
  }
});

describe('rules classifier: every label in both languages', () => {
  for (const [label, [english, french]] of Object.entries(SAMPLES)) {
    it(`sorts ${label} in English and French`, () => {
      assert.equal(sample(english).label, label, scoresOf(sample(english)));
      assert.equal(sample(french).label, label, scoresOf(sample(french)));
    });
  }

  it('has a sample and a signal for every label but unknown', () => {
    const labels = new Set(LABELS.map((label) => label.id).filter((id) => id !== 'unknown'));
    assert.deepEqual(new Set(Object.keys(SAMPLES)), labels);
    assert.deepEqual(new Set(SIGNALS.map((signal) => signal.label)), labels);
  });

  it('keeps French elisions from hiding a phrase', () => {
    assert.deepEqual(tokens("Police d'assurance invalidité"), ['police', "d'", 'assurance', 'invalidite']);
  });

  // main's _tokens gives exactly this (ruling 135): accents, a curly apostrophe, case, a ligature,
  // an elision only at a word's start, a slash and edge punctuation
  it('folds French accents and elisions as main does', () => {
    assert.deepEqual(tokens('Relevé d’épargne L\'AVIS jusqu\'à Qu\'il ﬁnal (Annexe/Schedule).'), [
      'releve',
      "d'",
      'epargne',
      "l'",
      'avis',
      "jusqu'a",
      "qu'",
      'il',
      'final',
      'annexe',
      'schedule',
    ]);
  });

  // The first reviewer's rare characters on the classify PR: each gives exactly what main's _tokens gives,
  // worked out with main's fold and str.split. Each mark below has combining class zero.
  for (const [name, mark] of [
    ['a grapheme joiner', '\u{34f}'],
    ['an enclosing hundred thousands sign', '\u{488}'],
    ['an enclosing circle', '\u{20dd}'],
    ['a spacing mark', '\u{903}'],
  ]) {
    it(`keeps ${name}, as main does`, () => {
      assert.deepEqual(tokens(`Slip${mark} form`), [`slip${mark}`, 'form']);
    });
  }

  it('still drops an accent written as its own mark', () => {
    assert.deepEqual(tokens('Rele\u0301ve'), ['releve']);
  });

  for (const [name, separator] of [
    ['file', '\x1c'],
    ['group', '\x1d'],
    ['record', '\x1e'],
    ['unit', '\x1f'],
    ['next line', '\x85'],
  ]) {
    it(`splits on the ${name} separator, as Python's split does`, () => {
      assert.deepEqual(tokens(`Slip${separator}form`), ['slip', 'form']);
    });
  }

  it('never splits on a byte order mark, as Python’s split never does', () => {
    assert.deepEqual(tokens('Slip\ufeffform'), ['slip\ufeffform']);
  });

  it('abstains to unknown with no signal', () => {
    const result = classify(titlePage('Pay Statement', 'Regular earnings 2970.83', 'Net pay 2169.77'));
    assert.deepEqual([result.label, result.abstained, result.confidence], ['unknown', true, 0]);
  });

  it('abstains on two equal signals', () => {
    const result = classify(titlePage('Chequing account and savings account summary'));
    assert.deepEqual([result.label, result.abstained], ['unknown', true]);
  });

  it('cites the words of every hit it scores', () => {
    const result = sample(SAMPLES['personal_tax.t1_return'][0]);
    assert.ok(result.signals.length > 0 && result.signals.every((hit) => hit.wordIds.length > 0));
    assert.equal(result.version, RULES_VERSION);
  });
});

describe('rules classifier: certainty words', () => {
  const bands: Array<[number, string]> = [
    [1, 'sure'],
    [0.85, 'sure'],
    [0.84, 'fairly_sure'],
    [0.5, 'fairly_sure'],
    [0.49, 'unsure'],
    [0.2, 'unsure'],
  ];
  for (const [confidence, word] of bands) {
    it(`reads ${confidence} as ${word}`, () => {
      assert.equal(certainty({ label: 'personal_tax.t4_slip', confidence, abstained: false }), word);
    });
  }

  it('gives an abstained or unknown sort no word', () => {
    assert.equal(certainty(classify(titlePage('Hello there'))), null);
    assert.equal(certainty({ label: 'unknown', confidence: 0, abstained: false }), null);
  });

  it('reads a sort on the minimum score as unsure', () => {
    const result = classify(titlePage('Investment Performance Report', 'Your holdings', 'Market value'));
    assert.deepEqual([result.label, result.confidence, certainty(result)], ['investment.statement', 0.4, 'unsure']);
  });

  it('rounds a confidence as Python does, a tie to the even thousandth', () => {
    assert.equal(round3(0.0625), 0.062);
    assert.equal(round3(0.1875), 0.188);
    assert.equal(round3(0.3125), 0.312);
    assert.equal(round3(0.4), 0.4);
    assert.equal(round3(2 / 3), 0.667);
    assert.equal(round3(0.8 * (1 - 2 / 8)), 0.6);
  });
});

describe('rules classifier: v1.3 short titles and their look-alikes', () => {
  const shortTitles: Array<[string, string]> = [
    ['RRSP STATEMENT', 'investment.statement'],
    ['TFSA Statement', 'investment.statement'],
    ['RESP statement', 'investment.statement'],
    ['RRIF Statement', 'investment.statement'],
    ['Relevé REER', 'investment.statement'],
    ['Relevé CELI', 'investment.statement'],
    ['SAVINGS STATEMENT', 'bank.savings_statement'],
    ['INSURANCE APPLICATION', 'insurance.application'],
    ["Demande d'assurance", 'insurance.application'],
    ['CORPORATE FINANCIAL STATEMENTS', 'corporate.financial_statement'],
    ['WILL', 'estate_trust.will'],
    ['T1 RETURN SUMMARY', 'personal_tax.t1_return'],
    ['T1 Summary 2024', 'personal_tax.t1_return'],
  ];
  for (const [title, label] of shortTitles) {
    it(`sorts "${title}" as ${label}`, () => {
      const body = label === 'estate_trust.will' ? 'Executor Test Person' : 'Client Name Test Person';
      const result = classify(titlePage(title, body));
      assert.deepEqual([result.label, result.abstained], [label, false], scoresOf(result));
    });
  }

  const lookAlikes: Array<[string, string]> = [
    ['LIVING WILL', 'estate_trust.will'],
    ['Personal Financial Statements', 'corporate.financial_statement'],
    ['What will happen to my RRSP', 'estate_trust.will'],
    ['T1 Adjustment Request', 'personal_tax.t1_return'],
  ];
  for (const [title, notLabel] of lookAlikes) {
    it(`never sorts the look-alike "${title}" as ${notLabel}`, () => {
      assert.notEqual(classify(titlePage(title, 'Executor Test Person')).label, notLabel);
    });
  }

  it('keeps a T1 holding employment income a T1', () => {
    assert.equal(classify(titlePage('T1 Summary 2024', 'Employment income 1.00', 'Total income 1.00')).label, 'personal_tax.t1_return');
  });

  it('keeps an insurance application titled so from a policy', () => {
    assert.equal(classify(titlePage('INSURANCE APPLICATION CRITICAL ILLNESS', 'Benefit 1.00')).label, 'insurance.application');
  });

  it('abstains on a French bank statement naming no account kind', () => {
    const result = classify(titlePage('RELEVE BANCAIRE', 'Solde final 1.00'));
    assert.deepEqual([result.label, result.abstained], ['unknown', true]);
  });

  it('is rules v1.5', () => {
    assert.equal(RULES_VERSION, 'rules-v1.5');
  });

  it('needs a will’s own words beside the title WILL', () => {
    assert.notEqual(classify(titlePage('WILL', 'Client Name Test Person')).label, 'estate_trust.will');
  });

  it('keeps a living will wrapped over two title lines from a will', () => {
    const words = [
      { id: 'p1-w1', text: 'LIVING', line: 'p1-l1', boxY: 0.03 },
      { id: 'p1-w2', text: 'WILL', line: 'p1-l2', boxY: 0.07 },
      { id: 'p1-w3', text: 'Executor', line: 'p1-l3', boxY: 0.3 },
    ];
    assert.notEqual(classify([{ pageNumber: 1, words }]).label, 'estate_trust.will');
  });
});

const NOA = [
  'Notice details',
  'Date issued March 3, 2025',
  'Notice of assessment',
  'We assessed your 2024 income tax and benefit return to calculate your balance.',
  'Balance from this assessment 1.00',
  'Explanation of changes and other important information',
];

describe('rules classifier: v1.4 filed returns, notices and an advisor’s file', () => {
  it('sorts a notice naming the return it assessed as a notice, surely', () => {
    const result = classify(documentPages([NOA]));
    assert.deepEqual([result.label, result.abstained], ['personal_tax.notice_of_assessment', false], scoresOf(result));
    assert.ok(result.confidence > 0.5);
  });

  it('never sorts another CRA notice as a sure notice of assessment', () => {
    const result = classify(documentPages([['Notice details', 'Date issued March 3, 2025', 'Account summary']]));
    assert.ok([null, 'unsure'].includes(certainty(result)), scoresOf(result));
  });

  it('does not let e-file cover pages use up the two pages', () => {
    const covers = [['EFILE', 'Client copy'], ['Prepared by Test Preparer'], ['EFILE summary']];
    const result = classify(documentPages([...covers, ['T1 Income Tax and Benefit Return', 'Identification']], [0, 0, 0, 120]));
    assert.deepEqual([result.label, result.abstained], ['personal_tax.t1_return', false], scoresOf(result));
  });

  it('stops reading after two full pages', () => {
    const result = classify(documentPages([['Cover letter'], ['Summary'], ['T1 Income Tax and Benefit Return']], [120, 120, 0]));
    assert.equal(result.label, 'unknown');
  });

  it('reads at most five pages', () => {
    const sparse = Array.from({ length: 5 }, () => ['EFILE']);
    const result = classify(documentPages([...sparse, ['T1 Income Tax and Benefit Return']], [0, 0, 0, 0, 0, 0]));
    assert.equal(result.label, 'unknown');
  });

  for (const title of ['IFA Checklist', 'Client package check list']) {
    it(`never sorts the checklist "${title}" as what it lists`, () => {
      const items = ['Notice of Assessment', 'T1 General', 'Articles of incorporation', 'Balance sheet'];
      const result = classify(documentPages([[title, ...items]]));
      assert.deepEqual([result.label, result.abstained, result.flags], ['unknown', true, ['checklist']], scoresOf(result));
    });
  }

  it('lets a checklist word on page two not stop a notice', () => {
    assert.equal(classify(documentPages([NOA, ['Checklist of documents to keep']], [120, 0])).label, 'personal_tax.notice_of_assessment');
  });

  const investments = [
    ['GIC Confirmation', 'Maturity date 2026-01-01', 'Interest rate 1.00%'],
    ['Guaranteed Investment Certificate', 'Principal 1.00'],
    ['Statement of Account', 'Opening balance 1.00', 'Interest 1.00'],
  ];
  for (const lines of investments) {
    it(`sorts "${lines[0]}" as an investment`, () => {
      const result = classify(documentPages([lines]));
      assert.deepEqual([result.label, result.abstained], ['investment.statement', false], scoresOf(result));
    });
  }

  it('never sorts a CRA statement of account as an investment', () => {
    const result = classify(documentPages([['Statement of Account', 'Canada Revenue Agency', 'Balance 1.00']]));
    assert.notEqual(result.label, 'investment.statement', scoresOf(result));
  });

  it('sorts personal finances as a net worth statement', () => {
    const result = classify(documentPages([['Personal Finances', 'Total assets 1.00', 'Total liabilities 1.00']]));
    assert.deepEqual([result.label, result.abstained], ['net_worth.statement', false], scoresOf(result));
  });

  const bankStatements: Array<[string, string]> = [
    ['Chequing account', 'bank.chequing_statement'],
    ['Savings account', 'bank.savings_statement'],
  ];
  for (const [body, label] of bankStatements) {
    it(`keeps a bank statement of account naming "${body}" a bank statement`, () => {
      const result = classify(documentPages([['Statement of Account', body, 'Closing balance 1.00']]));
      assert.equal(result.label, label, scoresOf(result));
    });
  }
});

describe('rules classifier: v1.5 T2, illustrations, in-force summaries and mortgages', () => {
  it('sorts a T2 package opening with its GIFI balance sheet as a T2', () => {
    const result = classify(
      documentPages(
        [
          ['GIFI Schedule 100 Balance sheet information', 'Total assets', 'Retained earnings'],
          ['Schedule 125 Income statement information', 'Total revenue'],
        ],
        [120, 120],
      ),
    );
    assert.deepEqual([result.label, result.abstained], ['corporate.t2_return', false], scoresOf(result));
  });

  it('keeps a company’s own financial statements financial statements', () => {
    assert.equal(classify(documentPages([['Balance Sheet', 'Notes to the financial statements']])).label, 'corporate.financial_statement');
  });

  it('sorts an illustration with a policy’s words as an illustration', () => {
    const result = classify(
      documentPages(
        [
          ['Life Insurance', 'Participating whole life', 'Illustration prepared for'],
          ['Death benefit', 'Values are not guaranteed'],
        ],
        [120, 120],
      ),
    );
    assert.deepEqual([result.label, result.abstained], ['insurance.illustration', false], scoresOf(result));
  });

  it('keeps a policy contract a policy', () => {
    assert.equal(classify(documentPages([['Policy Contract', 'Life insurance', 'Death benefit']])).label, 'insurance.policy_life');
  });

  it('sorts a policy summary titled so as an in-force summary', () => {
    const result = classify(documentPages([['Policy Summary', 'Policy details', 'Life insurance', 'Death benefit']]));
    assert.deepEqual([result.label, result.abstained], ['insurance.in_force_summary', false], scoresOf(result));
  });

  it('never counts "in force" in a contract’s text', () => {
    const result = classify(documentPages([['Your Life Insurance Policy', 'Death benefit', 'This policy remains in force']]));
    assert.equal(result.label, 'insurance.policy_life', scoresOf(result));
    assert.ok(!result.scores.some(([label]) => label === 'insurance.in_force_summary'));
  });

  it('never sorts an insurance renewal as a mortgage renewal', () => {
    assert.notEqual(classify(documentPages([['Renewal Notice', 'Your home insurance renewal']])).label, 'mortgage.renewal_notice');
  });

  it('sorts a mortgage renewal as a renewal, not a statement', () => {
    assert.equal(classify(documentPages([['Mortgage Renewal Notice', 'Your mortgage renewal options']])).label, 'mortgage.renewal_notice');
  });

  it('never sorts a company named for mortgages as a mortgage statement', () => {
    const result = classify(documentPages([['Notice of Articles', 'Test Mortgage Brokers Ltd.', 'Business Corporations Act']]));
    assert.equal(result.label, 'corporate.record', scoresOf(result));
    assert.ok(!result.scores.some(([label]) => label === 'mortgage.statement'));
  });

  // CR-2's BLOCK on main's #357: a contract's one mention of an illustration makes no illustration
  const contracts: string[][][] = [
    [['Term Life Insurance Policy', 'Death benefit 1.00', 'Any illustration is not part of this contract']],
    [['Universal Life Insurance Policy', 'Death benefit 1.00'], ['The sales illustration does not form part of this policy']],
    [['Policy number', 'Death benefit 1.00', 'This policy is not an illustration']],
  ];
  for (const pages of contracts) {
    it(`never sorts "${pages[0][0]}", which mentions an illustration, as one`, () => {
      const result = classify(documentPages(pages, pages.map(() => 120)));
      assert.ok(['insurance.policy_life', 'unknown'].includes(result.label), scoresOf(result));
      assert.ok(!result.scores.some(([label]) => label === 'insurance.illustration'));
    });
  }

  it('sorts an illustration naming itself on two pages as an illustration', () => {
    const result = classify(
      documentPages(
        [
          ['Life Insurance', 'Participating whole life', 'Illustration of values'],
          ['Death benefit', 'Cash value', 'Illustration continued'],
        ],
        [120, 120],
      ),
    );
    assert.deepEqual([result.label, result.abstained], ['insurance.illustration', false], scoresOf(result));
  });
});
