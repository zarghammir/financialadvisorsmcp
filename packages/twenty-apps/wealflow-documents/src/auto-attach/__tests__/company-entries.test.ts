import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { BUSINESS_NUMBER, DOCUMENT_ID, id, OTHER_BUSINESS_NUMBER } from '../../company/__tests__/company-fakes.ts';
import { COMPANY_FIELD_NAMES_BY_FAMILY } from '../../company/t2-company-values.ts';
import { type AttachOutcome, handleAutoAttachEvent } from '../attach-engine.ts';
import { ATTACH_SETTINGS, settingFor } from '../attach-settings.ts';
import { companyNameMatch } from '../company-subject.ts';
import { company, document, fakeTwenty, linkOf, NAME, NEW_ID, RC, run, statements, t2 } from './company-twenty-fake.ts';
import { OTHER_DOCUMENT_ID, unreviewed } from './twenty-fake.ts';

describe('the company settings lines (#994)', () => {
  it('lets only the statements line go by name alone (#1051)', () => {
    assert.deepEqual(ATTACH_SETTINGS.filter((setting) => setting.matchByNameAlone === true).map(({ family }) => family), ['CORPORATE_FINANCIALS']);
  });

  it('reads the same three fields the company routes read, and no shareholder row', () => {
    for (const family of ['T2', 'CORPORATE_FINANCIALS'] as const) {
      const setting = settingFor(family);
      assert.equal(setting?.subject, 'COMPANY');
      // #1253 reversed on 3 Dec: now enabled
      assert.equal(setting?.enabled, true);
      const names = COMPANY_FIELD_NAMES_BY_FAMILY[family];
      assert.deepEqual(setting?.factRoles, { [names.NAME]: 'name', [names.BUSINESS_NUMBER]: 'businessNumber', [names.TAX_YEAR_END]: 'taxYearEnd' });
      assert.deepEqual(setting?.nameField, ['name']);
    }
    // a shareholder's facts are named t2_schedule_50.parties.*, so a company line never reads a party's name or number
    for (const fieldName of ATTACH_SETTINGS.flatMap(({ factRoles }) => Object.keys(factRoles))) assert.doesNotMatch(fieldName, /\.parties\./);
  });

  it('keeps the settings file free of imports, so the screen can read it', () => {
    assert.doesNotMatch(readFileSync(new URL('../attach-settings.ts', import.meta.url), 'utf8'), /^import /m);
  });
});

describe('the T2 entry (#994)', () => {
  it('makes a new company with the number read, at the id its root gives, and links the T2 to it', async () => {
    const twenty = fakeTwenty();
    assert.deepEqual(await run(twenty), { outcome: 'created', recordId: NEW_ID, filled: 0, fillIncomplete: false });
    assert.deepEqual(twenty.state.companies, [{ id: NEW_ID, name: NAME, businessNumber: BUSINESS_NUMBER, taxYearEnd: '2024-12-31' }]);
    assert.deepEqual(linkOf(twenty), { personId: null, companyId: NEW_ID, clientSetBy: 'AUTO_CREATED' });
    assert.deepEqual(twenty.writes, ['createCompany', 'updateExtractedDocuments']);
    assert.deepEqual(twenty.outcomes, ['created'], 'the outcome code lands on the document (#1016)');
  });

  it('attaches to the one company with the same root, moves its year end forward, and never renames it or changes its number', async () => {
    const twenty = fakeTwenty({ companies: [company(1, { name: 'MAPLE RIDGE HOLDINGS LIMITED', taxYearEnd: '2023-12-31' })] });
    assert.deepEqual(await run(twenty), { outcome: 'attached', recordId: id(1), filled: 1, fillIncomplete: false });
    assert.deepEqual(twenty.state.companies, [company(1, { name: 'MAPLE RIDGE HOLDINGS LIMITED', taxYearEnd: '2024-12-31' })]);
    assert.deepEqual(linkOf(twenty), { personId: null, companyId: id(1), clientSetBy: 'AUTO_ATTACHED' });
  });

  it('attaches to a company with the root and a typo in its name, or no name, and leaves a later year end alone', async () => {
    for (const name of ['Maple Rigde Holdings Ltd', '', null]) {
      const twenty = fakeTwenty({ companies: [company(1, { name, taxYearEnd: '2025-12-31' })] });
      assert.deepEqual(await run(twenty), { outcome: 'attached', recordId: id(1), filled: 0, fillIncomplete: false }, String(name));
      assert.equal(twenty.state.companies[0].name, name);
      assert.equal(twenty.state.companies[0].taxYearEnd, '2025-12-31');
    }
  });

  it('puts the same T2 twice, and two runs at once, on one company', async () => {
    const documents = [document(), document({ id: OTHER_DOCUMENT_ID })];
    const facts = [...t2(), ...t2().map((fact) => ({ ...fact, id: `${fact.id.slice(0, -3)}9${fact.id.slice(-2)}`, extractedDocumentId: OTHER_DOCUMENT_ID }))];
    const twice = fakeTwenty({ documents, facts });
    assert.equal((await run(twice)).outcome, 'created');
    assert.equal((await run(twice, OTHER_DOCUMENT_ID)).outcome, 'attached');
    const atOnce = fakeTwenty({ documents, facts });
    assert.equal((await run(atOnce)).outcome, 'created');
    // the second run read the list before the first wrote: its create hits the same id, it lists again, it attaches
    atOnce.state.staleOnce = [];
    assert.equal((await run(atOnce, OTHER_DOCUMENT_ID)).outcome, 'attached');
    for (const twenty of [twice, atOnce]) {
      assert.equal(twenty.state.companies.length, 1);
      assert.equal(linkOf(twenty, OTHER_DOCUMENT_ID).companyId, NEW_ID);
    }
  });

  it('never brings back a company that was deleted: it waits', async () => {
    const twenty = fakeTwenty({ deletedIds: [NEW_ID] });
    assert.deepEqual(await run(twenty), { outcome: 'wait', code: 'create_refused' });
    assert.deepEqual(twenty.state.companies, []);
    assert.equal(linkOf(twenty).companyId, null);
  });

  const WAITS: [string, Parameters<typeof fakeTwenty>[0], string][] = [
    ['the root on a company with a clearly different name', { companies: [company(1, { name: 'Northern Lights Bakery Inc.' })] }, 'name_differs'],
    ['two companies with the root', { companies: [company(1), company(2, { businessNumber: `${BUSINESS_NUMBER}RT0001` })] }, 'several_same_identity'],
    ['a company with the same name and another number', { companies: [company(1, { businessNumber: OTHER_BUSINESS_NUMBER })] }, 'similar_name'],
    ['a company with the same name and no number', { companies: [company(1, { businessNumber: null })] }, 'similar_name'],
    ['a company with a similar name and no number', { companies: [company(1, { name: 'Maple Rigde Holdings', businessNumber: null })] }, 'similar_name'],
    ['a business number held for review', { facts: t2().map((fact) => (fact.fieldName.endsWith('business_number') ? { ...fact, holdReason: 'low_confidence' } : fact)) }, 'business_number_unsure'],
    ['a business number the advisor rejected', { facts: t2().map((fact) => (fact.fieldName.endsWith('business_number') ? { ...fact, status: 'REJECTED' } : fact)) }, 'business_number_unsure'],
    ['a business number read two ways', { facts: [...t2({ businessNumber: RC }), unreviewed(5, 't2_schedule_50.business_number', `${BUSINESS_NUMBER}RT0001`)] }, 'business_number_unsure'],
    ['a business number that is not one', { facts: t2({ businessNumber: '12345678' }) }, 'business_number_unreadable'],
    ['no business number', { facts: t2().filter((fact) => !fact.fieldName.endsWith('business_number')) }, 'no_business_number'],
    ['no name', { facts: t2().filter((fact) => !fact.fieldName.endsWith('legal_name')) }, 'no_name'],
    ['a name held for review', { facts: t2().map((fact) => (fact.fieldName.endsWith('legal_name') ? { ...fact, holdReason: 'low_confidence' } : fact)) }, 'name_unsure'],
    ['a name read two ways ("Ltd" and "Inc")', { facts: [...t2(), unreviewed(6, 't2_schedule_50.legal_name', 'Maple Ridge Holdings Inc.')] }, 'name_unsure'],
    ['a company list too long to read whole', { companiesCapped: true }, 'list_incomplete'],
  ];
  for (const [name, setup, code] of WAITS) {
    it(`waits for ${name}`, async () => {
      const twenty = fakeTwenty(setup);
      assert.deepEqual(await run(twenty), { outcome: 'wait', code });
      assert.deepEqual(twenty.writes, []);
    });
  }

  it('never touches a T2 already on a person or a company, and never puts one on a person', async () => {
    for (const change of [{ personId: id(9) }, { companyId: id(9) }]) {
      const twenty = fakeTwenty({ documents: [document(change)] });
      assert.deepEqual(await run(twenty), { outcome: 'skip', code: 'already_linked' });
      assert.deepEqual(twenty.writes, []);
    }
    const twenty = fakeTwenty();
    await run(twenty);
    assert.equal(linkOf(twenty).personId, null);
    assert.ok(twenty.writes.every((write) => !/Person|People/.test(write)), twenty.writes.join());
  });

  it('logs codes only: never the name, the number or its root, even when a create error quotes them', async () => {
    const lines: string[] = [];
    const [log, warn] = [console.log, console.warn];
    console.log = (...words: unknown[]) => void lines.push(words.join(' '));
    console.warn = console.log;
    try {
      await run(fakeTwenty());
      await run(fakeTwenty({ deletedIds: [NEW_ID] }));
      await run(fakeTwenty({ companies: [company(1, { name: 'Northern Lights Bakery Inc.' })] }));
    } finally {
      [console.log, console.warn] = [log, warn];
    }
    assert.ok(lines.length >= 3);
    for (const line of lines) assert.doesNotMatch(line, /123456789|Maple|Ridge|Northern/, line);
  });
});

describe('the financial statements entry (#994)', () => {
  // #1051: with no business number printed, the name alone, onto an existing company only
  describe('with no business number printed', () => {
    const onlyName = (companies: ReturnType<typeof company>[]) =>
      fakeTwenty({ documents: [document({ documentFamily: 'CORPORATE_FINANCIALS' })], facts: statements(), companies });

    it('goes onto the one company of that name, with or without a number, set by AUTO_ATTACHED and its own code', async () => {
      for (const businessNumber of [RC, null]) {
        const twenty = onlyName([company(1, { name: 'MAPLE RIDGE HOLDINGS LIMITED', businessNumber }), company(2, { name: 'Northern Lights Bakery Inc.', businessNumber: OTHER_BUSINESS_NUMBER })]);
        assert.deepEqual(await run(twenty), { outcome: 'attached_by_name', recordId: id(1), filled: 1, fillIncomplete: false });
        assert.deepEqual(linkOf(twenty), { personId: null, companyId: id(1), clientSetBy: 'AUTO_ATTACHED' });
        assert.deepEqual(twenty.state.companies[0], company(1, { name: 'MAPLE RIDGE HOLDINGS LIMITED', businessNumber, taxYearEnd: '2025-03-31' }), 'never renamed, its number never changed');
        assert.deepEqual(twenty.outcomes, ['attached_by_name']);
      }
    });

    const WAITS: [string, ReturnType<typeof company>[], string][] = [
      ['no company at all', [], 'no_company_by_name'],
      ['no company of that name', [company(1, { name: 'Northern Lights Bakery Inc.' })], 'no_company_by_name'],
      ['a company with no name', [company(1, { name: null }), company(2, { name: '' })], 'no_company_by_name'],
      ['only a company a typo away', [company(1, { name: 'Maple Rigde Holdings' })], 'similar_name'],
      ['two companies of that name', [company(1), company(2, { businessNumber: OTHER_BUSINESS_NUMBER })], 'several_by_name'],
      ['two that differ only in legal form', [company(1, { name: 'Maple Ridge Holdings Inc.' }), company(2, { name: 'Maple Ridge Holdings Ltd', businessNumber: null })], 'several_by_name'],
    ];
    for (const [name, companies, code] of WAITS) {
      it(`waits, and never makes a company, for ${name}`, async () => {
        const twenty = onlyName(companies);
        assert.deepEqual(await run(twenty), { outcome: 'wait', code });
        assert.deepEqual(twenty.writes, []);
        assert.equal(twenty.state.companies.length, companies.length);
        assert.deepEqual(twenty.outcomes, [`waiting:${code}`]);
      });
    }

    // CR-1 on #1057, product ruling: a near-twin makes the name not unique enough to trust
    it('waits for the one company of that name beside another a typo away', async () => {
      const twenty = onlyName([company(1), company(2, { name: 'Maple Rigde Holdings', businessNumber: null })]);
      assert.deepEqual(await run(twenty), { outcome: 'wait', code: 'several_by_name' });
      assert.deepEqual(twenty.writes, []);
    });

    // CR-1's probe: one misread digit or a joined name must never pick the company
    const NEAR: [string, string[], string][] = [
      ['1234567 Alberta Ltd.', ['1234567 Alberta Ltd', '1234576 Alberta Ltd'], 'several_by_name'],
      ['1234567 Alberta Ltd.', ['1234567 Alberta Ltd', '1234561 Alberta Ltd'], 'several_by_name'],
      ['1234567 Alberta Ltd.', ['1234567 Alberta Inc', '1234567 Alberta Ltd'], 'several_by_name'],
      ['Maple Ridge Holdings Ltd', ['Maple Ridge Holding Ltd', 'Maple Ridge Holdings Inc'], 'several_by_name'],
      ['1234567 Alberta Ltd.', ['1234567 B.C. Ltd'], 'no_company_by_name'],
      ['A & B Holdings Inc', ['A and B Holdings Inc'], 'no_company_by_name'],
      ['Starcorp Ltd', ['Star Inc'], 'similar_name'],
      ['Pine Apple Inc', ['Pineapple Ltd'], 'similar_name'],
    ];
    for (const [read, names, code] of NEAR) {
      it(`waits ${code} for "${read}" against ${names.map((name) => `"${name}"`).join(' and ')}`, async () => {
        const twenty = fakeTwenty({
          documents: [document({ documentFamily: 'CORPORATE_FINANCIALS' })],
          facts: statements({ name: read }),
          companies: names.map((name, index) => company(index + 1, { name, businessNumber: null })),
        });
        assert.deepEqual(await run(twenty), { outcome: 'wait', code });
        assert.deepEqual(twenty.writes, []);
      });
    }

    it('still goes by name past whole legal-form words and accents', async () => {
      for (const [read, name] of [['Café Montréal Ltée', 'Cafe Montreal Inc'], ['1234567 Alberta Ltd.', '1234567 ALBERTA LIMITED']]) {
        const twenty = fakeTwenty({
          documents: [document({ documentFamily: 'CORPORATE_FINANCIALS' })],
          facts: statements({ name: read }),
          companies: [company(1, { name, businessNumber: null })],
        });
        assert.equal((await run(twenty)).outcome, 'attached_by_name');
      }
    });

    it('waits for a list too long to read whole', async () => {
      const twenty = fakeTwenty({ documents: [document({ documentFamily: 'CORPORATE_FINANCIALS' })], facts: statements(), companiesCapped: true });
      assert.deepEqual(await run(twenty), { outcome: 'wait', code: 'list_incomplete' });
      assert.deepEqual(twenty.writes, []);
    });

    // only a number not printed at all goes by name: one held or not well formed still waits
    it('keeps waiting for a number held for review or not well formed, even with one company of that name', async () => {
      const facts = [statements({ businessNumber: RC }).map((fact) => (fact.fieldName.endsWith('business_number') ? { ...fact, holdReason: 'low_confidence' } : fact)), statements({ businessNumber: '12345678' })];
      for (const [index, code] of ['business_number_unsure', 'business_number_unreadable'].entries()) {
        const twenty = fakeTwenty({ documents: [document({ documentFamily: 'CORPORATE_FINANCIALS' })], facts: facts[index], companies: [company(1)] });
        assert.deepEqual(await run(twenty), { outcome: 'wait', code });
        assert.deepEqual(twenty.writes, []);
      }
    });

    it('leaves a T2 with no number waiting: it has no name path', async () => {
      const twenty = fakeTwenty({ facts: t2().filter((fact) => !fact.fieldName.endsWith('business_number')), companies: [company(1)] });
      assert.deepEqual(await run(twenty), { outcome: 'wait', code: 'no_business_number' });
      assert.deepEqual(twenty.writes, []);
    });
  });

  it('waits when the number it prints is not the number of the company of that name, and makes none', async () => {
    const twenty = fakeTwenty({
      documents: [document({ documentFamily: 'CORPORATE_FINANCIALS' })],
      facts: statements({ businessNumber: RC }),
      companies: [company(1, { businessNumber: OTHER_BUSINESS_NUMBER })],
    });
    assert.deepEqual(await run(twenty), { outcome: 'wait', code: 'similar_name' });
    assert.deepEqual(twenty.writes, []);
  });

  it('goes onto the company its T2 made when it prints the number, and makes one when none has it', async () => {
    const documents = [document(), document({ id: OTHER_DOCUMENT_ID, documentFamily: 'CORPORATE_FINANCIALS' })];
    const twenty = fakeTwenty({ documents, facts: [...t2(), ...statements({ businessNumber: RC, documentId: OTHER_DOCUMENT_ID })] });
    assert.equal((await run(twenty)).outcome, 'created');
    assert.deepEqual(await run(twenty, OTHER_DOCUMENT_ID), { outcome: 'attached', recordId: NEW_ID, filled: 1, fillIncomplete: false });
    assert.equal(twenty.state.companies[0].taxYearEnd, '2025-03-31');
    assert.equal(twenty.state.companies[0].businessNumber, BUSINESS_NUMBER);
    assert.deepEqual(linkOf(twenty, OTHER_DOCUMENT_ID), { personId: null, companyId: NEW_ID, clientSetBy: 'AUTO_ATTACHED' });

    const alone = fakeTwenty({ documents: [document({ documentFamily: 'CORPORATE_FINANCIALS' })], facts: statements({ businessNumber: RC }) });
    assert.deepEqual(await run(alone), { outcome: 'created', recordId: NEW_ID, filled: 0, fillIncomplete: false });
    assert.deepEqual(alone.state.companies, [{ id: NEW_ID, name: NAME, businessNumber: RC, taxYearEnd: '2025-03-31' }]);
  });
});

describe('the company name compare (#994)', () => {
  it('is same past legal-form words, similar a typo away, empty for a stored name with no letters', () => {
    assert.equal(companyNameMatch(NAME, 'maple ridge holdings limited'), 'same');
    assert.equal(companyNameMatch(NAME, 'Maple Rigde Holdings'), 'similar');
    // same only word for word: a glued legal form or joined words is a typo away (CR-1, #1057)
    assert.equal(companyNameMatch('Starcorp Ltd', 'Star Inc'), 'similar');
    assert.equal(companyNameMatch('Pine Apple Inc', 'Pineapple Ltd'), 'similar');
    assert.equal(companyNameMatch('Maple Ridge HoldingsInc.', 'Maple Ridge Holdings'), 'similar');
    assert.equal(companyNameMatch(NAME, 'Northern Lights Bakery'), 'differs');
    assert.equal(companyNameMatch(NAME, ''), 'empty');
    assert.equal(companyNameMatch(NAME, ' - '), 'empty');
  });
});

describe('the automatic line after an advisor changes the company (#994)', () => {
  it('clears "set by" when the Company field is changed by hand, and leaves the advisor’s own confirm alone', async () => {
    const twenty = fakeTwenty({ documents: [document({ companyId: id(2), clientSetBy: 'AUTO_CREATED' })] });
    const event = { documentId: DOCUMENT_ID, status: 'READY', previousStatus: 'READY', companyId: id(2), clientSetBy: 'AUTO_CREATED' };
    const cleared: AttachOutcome | { outcome: string } = await handleAutoAttachEvent({ ...event, updatedFields: ['companyId'] }, twenty.dependencies);
    assert.equal(cleared.outcome, 'cleared');
    assert.equal(linkOf(twenty).clientSetBy, null);
    const confirmed = await handleAutoAttachEvent({ ...event, clientSetBy: 'ADVISOR', updatedFields: ['companyId', 'clientSetBy'] }, twenty.dependencies);
    assert.equal(confirmed.outcome, 'nothing');
  });
});
