import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  businessNumberRoot,
  type CompanyCandidate,
  findCompanyMatches,
  MATCH_LABELS,
  MAX_SHOWN_MATCHES,
} from '../match-company.ts';

// Synthetic only: made-up names, and business numbers that fail the check digit.
const BUSINESS_NUMBER = '123456789';
const OTHER_BUSINESS_NUMBER = '987654321';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const company = (n: number, name: string | null, businessNumber: string | null = null): CompanyCandidate => ({
  id: id(n),
  name,
  businessNumber,
});

describe('business number root (#621, R149)', () => {
  it('is the first nine digits, whatever the program or the spacing', () => {
    for (const raw of [BUSINESS_NUMBER, `${BUSINESS_NUMBER}RC0001`, '123 456 789 rt 0002', '123-456-789']) {
      assert.equal(businessNumberRoot(raw), BUSINESS_NUMBER, raw);
    }
  });

  it('is nothing for an empty or unreadable number', () => {
    for (const raw of [null, undefined, '', '12345678', '123456789R0001', 42]) {
      assert.equal(businessNumberRoot(raw), undefined, String(raw));
    }
  });
});

describe('company matches for a T2 (#621)', () => {
  it('finds the same company by business number and name', () => {
    const result = findCompanyMatches({ name: 'Maple Ridge Holdings Ltd.', businessNumber: `${BUSINESS_NUMBER}RC0001` }, [
      company(1, 'Maple Ridge Holdings Inc.', BUSINESS_NUMBER),
    ]);
    assert.deepEqual(result, {
      shown: [
        {
          companyId: id(1),
          companyName: 'Maple Ridge Holdings Inc.',
          label: MATCH_LABELS.SAME_BUSINESS_NUMBER,
          nameDiffers: false,
          businessNumberDiffers: false,
        },
      ],
      moreCount: 0,
    });
  });

  it('finds a renamed company by its business number, and says the name differs', () => {
    const [match] = findCompanyMatches({ name: 'Bluewater Trading Inc.', businessNumber: BUSINESS_NUMBER }, [
      company(1, 'Maple Ridge Holdings Inc.', BUSINESS_NUMBER),
    ]).shown;
    assert.equal(match.label, MATCH_LABELS.SAME_BUSINESS_NUMBER);
    assert.equal(match.nameDiffers, true);
  });

  it('matches the same root under another program account', () => {
    const [match] = findCompanyMatches({ name: 'Maple Ridge Holdings Ltd.', businessNumber: `${BUSINESS_NUMBER}RC0001` }, [
      company(1, 'Maple Ridge Holdings Ltd.', `${BUSINESS_NUMBER}RT0001`),
    ]).shown;
    assert.equal(match.label, MATCH_LABELS.SAME_BUSINESS_NUMBER);
  });

  it('matches by name across Ltd, Inc, Limitée and a glued suffix', () => {
    const result = findCompanyMatches({ name: 'Les Placements Érable Limitée' }, [
      company(1, 'Les Placements Erable Inc.'),
      company(2, 'LES PLACEMENTS ERABLE LTD'),
      company(3, 'Les Placements ErableInc.'),
    ]);
    assert.deepEqual(
      result.shown.map((match) => match.label),
      [MATCH_LABELS.SAME_NAME, MATCH_LABELS.SAME_NAME, MATCH_LABELS.SAME_NAME],
    );
  });

  it('calls a one-letter OCR slip in a long name similar, not the same', () => {
    const [match] = findCompanyMatches({ name: 'Northwlnd Ventures Inc.' }, [company(1, 'Northwind Ventures Inc.')]).shown;
    assert.equal(match.label, MATCH_LABELS.SIMILAR_NAME);
  });

  it('shows nothing for a different company', () => {
    assert.deepEqual(
      findCompanyMatches({ name: 'Northwind Ventures Inc.', businessNumber: BUSINESS_NUMBER }, [
        company(1, 'Bluewater Trading Inc.', OTHER_BUSINESS_NUMBER),
        company(2, 'Acme Inc.'),
      ]),
      { shown: [], moreCount: 0 },
    );
  });

  it('matches by name alone when the T2 has no business number read (D11)', () => {
    const [match] = findCompanyMatches({ name: 'Maple Ridge Holdings Ltd.' }, [
      company(1, 'Maple Ridge Holdings Inc.', BUSINESS_NUMBER),
    ]).shown;
    assert.equal(match.label, MATCH_LABELS.SAME_NAME);
    assert.equal(match.businessNumberDiffers, false);
  });

  it('flags a same-name company whose business number differs (R153)', () => {
    const [match] = findCompanyMatches({ name: 'Maple Ridge Holdings Ltd.', businessNumber: BUSINESS_NUMBER }, [
      company(1, 'Maple Ridge Holdings Inc.', OTHER_BUSINESS_NUMBER),
    ]).shown;
    assert.equal(match.label, MATCH_LABELS.SAME_NAME);
    assert.equal(match.businessNumberDiffers, true);
  });

  it('puts the same business number first, then the same name, then similar, then by name', () => {
    const result = findCompanyMatches({ name: 'Northwind Ventures Inc.', businessNumber: BUSINESS_NUMBER }, [
      company(1, 'Northwlnd Ventures Inc.'),
      company(2, 'Northwind Ventures Ltd.'),
      company(3, 'Bluewater Trading Inc.', BUSINESS_NUMBER),
      company(4, 'Northwind Ventures Corp.'),
    ]);
    assert.deepEqual(
      result.shown.map((match) => match.companyId),
      [id(3), id(4), id(2)],
    );
    assert.equal(result.moreCount, 1);
    assert.equal(MAX_SHOWN_MATCHES, 3);
  });

  it('never picks one: no match carries a selection, a business number or its root (R148, R149)', () => {
    const result = findCompanyMatches({ name: 'Maple Ridge Holdings Ltd.', businessNumber: BUSINESS_NUMBER }, [
      company(1, 'Maple Ridge Holdings Inc.', BUSINESS_NUMBER),
    ]);
    assert.deepEqual(Object.keys(result).sort(), ['moreCount', 'shown']);
    assert.deepEqual(Object.keys(result.shown[0]).sort(), [
      'businessNumberDiffers',
      'companyId',
      'companyName',
      'label',
      'nameDiffers',
    ]);
    assert.ok(!JSON.stringify(result).includes(BUSINESS_NUMBER));
  });

  it('shows nothing when the T2 has neither a name nor a business number', () => {
    assert.deepEqual(findCompanyMatches({}, [company(1, 'Maple Ridge Holdings Inc.', BUSINESS_NUMBER)]), {
      shown: [],
      moreCount: 0,
    });
  });
});
