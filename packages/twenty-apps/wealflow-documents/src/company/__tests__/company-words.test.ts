import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { isCompanyFamily } from '../company-families.ts';
import {
  automaticWords,
  COMPANY_REFUSAL_WORDS,
  companyIntroWords,
  companyNotesWords,
  companyRefusalWords,
  companySavedTitleWords,
  MATCH_LABEL_WORDS,
  matchNoteWords,
  matchTagColor,
  newCompanyRows,
  unreadableWords,
} from '../company-words.ts';
import { CONFIRM_NOTES } from '../handle-company-request.ts';
import { MATCH_LABELS } from '../match-company.ts';

const NAME = 'Maple Ridge Holdings Ltd.';
const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

describe('the company box’s words (#972)', () => {
  it('has plain words for every refusal the routes return, and a true sentence for one it doesn’t know', () => {
    const handler = source('../handle-company-request.ts');
    const types = handler.slice(handler.indexOf('type CommonRefusal'), handler.indexOf('const STILL_READING'));
    const codes = ['no_member', ...[...types.matchAll(/\|\s*'([a-z_]+)'/g)].map((found) => found[1])];
    assert.ok(codes.includes('not_company_document') && codes.includes('business_number_on_file'));
    for (const code of codes) assert.ok(code in COMPANY_REFUSAL_WORDS, code);
    for (const words of Object.values(COMPANY_REFUSAL_WORDS)) {
      assert.ok(words.title.length > 0 && words.body.endsWith('.'), words.title);
      assert.doesNotMatch(`${words.title} ${words.body}`, /T2 only|not_|_/);
    }
    assert.deepEqual(companyRefusalWords('a_newer_code'), { title: 'That didn’t go through', body: 'Nothing was saved. Reload the page and try again.' });
    assert.deepEqual(companyRefusalWords(undefined), companyRefusalWords('a_newer_code'));
    assert.match(companyRefusalWords('no_name').body, /^Approve the company name/);
  });

  it('says what was read and what was compared, never a compare that did not run', () => {
    assert.equal(
      companyIntroWords({ family: 'T2', name: NAME, hasBusinessNumber: true, matches: 2, complete: true }),
      `Company name on this T2: ${NAME} 2 of your companies fit. Nothing is linked until you choose.`,
    );
    assert.equal(
      companyIntroWords({ family: 'T2', name: NAME, hasBusinessNumber: true, matches: 0, complete: true }),
      `Company name on this T2: ${NAME} No company has this business number or this name.`,
    );
    assert.equal(
      companyIntroWords({ family: 'CORPORATE_FINANCIALS', name: NAME, hasBusinessNumber: false, matches: 0, complete: false }),
      `Company name on these statements: ${NAME} None of the companies that were compared has this name. No business number is approved on these statements, so numbers weren’t compared.`,
    );
    assert.equal(
      companyIntroWords({ family: 'CORPORATE_FINANCIALS', name: null, hasBusinessNumber: false, matches: 0, complete: true }),
      'No company name is approved on these statements yet. Approve the company name or business number to see which company it fits.',
    );
    assert.equal(
      companyIntroWords({ family: 'T2', name: null, hasBusinessNumber: true, matches: 1, complete: true }),
      'No company name is approved on this T2 yet. 1 of your companies fits. Nothing is linked until you choose.',
    );
    assert.equal(
      companyIntroWords({ family: 'T2', name: 'Maple Ridge Holdings Inc', hasBusinessNumber: true, matches: 0, complete: true }),
      'Company name on this T2: Maple Ridge Holdings Inc. No company has this business number or this name.',
    );
  });

  it('marks only a shared business number as strong, and says what differs', () => {
    assert.equal(matchTagColor(MATCH_LABELS.SAME_BUSINESS_NUMBER), 'green');
    assert.equal(matchTagColor(MATCH_LABELS.SAME_NAME), 'orange');
    assert.equal(matchTagColor(MATCH_LABELS.SIMILAR_NAME), 'orange');
    assert.deepEqual(Object.keys(MATCH_LABEL_WORDS).sort(), Object.values(MATCH_LABELS).sort());
    assert.equal(matchNoteWords({ label: MATCH_LABELS.SAME_BUSINESS_NUMBER, nameDiffers: true, businessNumberDiffers: false }), 'Different name on file');
    assert.equal(matchNoteWords({ label: MATCH_LABELS.SAME_NAME, nameDiffers: false, businessNumberDiffers: true }), 'Different business number on file');
    assert.equal(matchNoteWords({ label: MATCH_LABELS.SIMILAR_NAME, nameDiffers: false, businessNumberDiffers: false }), '');
  });

  it('names the business number a new company starts with, and never shows it', () => {
    assert.deepEqual(newCompanyRows({ family: 'T2', name: NAME, hasBusinessNumber: true, taxYearEnd: '2024-12-31' }), [
      ['Name', NAME],
      ['Business number', 'As approved on this T2'],
      ['Year end', '31 Dec 2024'],
    ]);
    assert.deepEqual(newCompanyRows({ family: 'CORPORATE_FINANCIALS', name: NAME, hasBusinessNumber: false, taxYearEnd: null }).slice(1), [
      ['Business number', 'Stays empty'],
      ['Year end', 'Stays empty'],
    ]);
  });

  it('says which approved value can’t be read, and nothing when all can', () => {
    assert.equal(unreadableWords('T2', []), undefined);
    assert.deepEqual(unreadableWords('T2', ['business_number', 'tax_year_end']), {
      title: 'The approved business number and year end can’t be read',
      body: 'It is left out of the company. Correct it in the values on this T2, then press Check again.',
    });
  });

  it('the saved line says what happened, by whom, and every note the server gave', () => {
    assert.equal(companySavedTitleWords('T2', NAME, false), `The T2 is linked to ${NAME}`);
    assert.equal(companySavedTitleWords('CORPORATE_FINANCIALS', NAME, false), `The statements are linked to ${NAME}`);
    assert.equal(companySavedTitleWords('CORPORATE_FINANCIALS', NAME, true), `${NAME} was created, and the statements linked to it`);
    assert.equal(companySavedTitleWords('T2', null, false), 'The T2 is linked to a company');
    assert.equal(automaticWords('AUTO_ATTACHED'), 'Attached to company automatically');
    assert.equal(automaticWords('AUTO_CREATED'), 'New company made automatically');
    assert.equal(automaticWords('ADVISOR'), undefined);
    assert.equal(automaticWords(null), undefined);
    // a link on the name alone says so; any other code keeps the plain line
    assert.equal(automaticWords('AUTO_ATTACHED', 'attached_by_name'), 'Attached to company by name');
    assert.equal(automaticWords('AUTO_ATTACHED', 'attached'), 'Attached to company automatically');
    assert.equal(automaticWords('ADVISOR', 'attached_by_name'), undefined);
    const notes = companyNotesWords(Object.values(CONFIRM_NOTES));
    assert.match(notes, /keeps its own business number/);
    assert.match(notes, /another company already has it/);
    assert.match(notes, /couldn’t be filled in/);
    assert.equal(companyNotesWords([]), '');
  });

  it('is safe for the browser bundle: it imports types and browser-safe words only', () => {
    for (const line of source('../company-words.ts').split('\n').filter((text) => text.startsWith('import'))) {
      assert.match(line, /^import type |from '..\/person-from-documents\/attach-words.ts';$/, line);
    }
    assert.doesNotMatch(source('../company-families.ts'), /^import /m);
  });
});

describe('the company box in Review (#972)', () => {
  const box = source('../../components/which-company.tsx');

  it('shows for a company’s document, and the person box for every other', () => {
    assert.equal(isCompanyFamily('T2'), true);
    assert.equal(isCompanyFamily('CORPORATE_FINANCIALS'), true);
    for (const family of ['T1', 'NOA', 'TAX_FORM', '', null, undefined]) assert.equal(isCompanyFamily(family), false, String(family));
    const review = source('../../components/document-review.tsx');
    assert.match(review, /isCompanyFamily\(document\.documentFamily\)\s*\?\s*<WhichCompany /);
    assert.match(review, /companyId: true/);
    // the automatic step's mark reaches the box, and Review stops checking once either link is set
    assert.match(review, /<WhichCompany [^>]*companySetBy=\{document\.clientSetBy\}/);
    assert.match(review, /clientSetBy: true/);
    assert.match(review, /!next\.personId && !next\.companyId && AUTO_ATTACH_FAMILIES/);
  });

  it('is built from the person box’s own parts and the kit: nothing hand-drawn, no literal colour', () => {
    assert.match(box, /import \{ Box, boxStyle as style, Choices, Notice, Rows \} from '.\/who-is-this-for';/);
    for (const piece of ['Box', 'Choices', 'Rows', 'Notice', 'Button', 'KitTag', 'KitCallout', 'Avatar', 'Skeleton', 'Heading', 'Text']) assert.match(box, new RegExp(`<${piece}[\\s.>]`), piece);
    assert.doesNotMatch(box, /<(button|input|select|textarea|table)[\s>]/);
    assert.doesNotMatch(box, /Card\.|<Callout[\s>]|twenty-ui\/components\/feedback|tertiary/);
    assert.doesNotMatch(box, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
    assert.doesNotMatch(box, /variant="(ghost|link|soft)"/);
    assert.match(box, /import type \{[^}]*\} from '..\/company\/handle-company-request';/);
  });

  it('wraps the shared table’s words, so a phone sees the whole value column (ui-standards Floor 6)', () => {
    const shared = source('../../components/who-is-this-for.tsx');
    for (const part of ['headCell', 'cell']) {
      const line = shared.split('\n').find((text) => text.trimStart().startsWith(`${part}: {`)) ?? '';
      assert.match(line, /whiteSpace: 'normal', overflowWrap: 'anywhere'/, part);
    }
    // the label column breaks between words only
    assert.match(shared, /labelHeadCell: \{ \.\.\.styles\.headCell, overflowWrap: 'normal' \}/);
    assert.match(shared, /labelCell: \{ \.\.\.styles\.cell, overflowWrap: 'normal' \}/);
    assert.match(shared, /column === 0 \? style\(\)\.labelHeadCell : (?:numeric \? style\(\)\.numberHeadCell : )?style\(\)\.headCell/);
    assert.match(shared, /column === 0 \? style\(\)\.labelCell : (?:numeric \? style\(\)\.numberCell : )?style\(\)\.cell/);
    assert.doesNotMatch(shared.slice(shared.indexOf('headCell:')), /whiteSpace: 'nowrap'/);
  });

  it('links, creates behind the confirm dialog, and opens the company once saved', () => {
    assert.match(box, /'\/s\/company-matches'/);
    assert.match(box, /'\/s\/confirm-company'/);
    assert.match(box, /openCommandConfirmationModal\(\{[\s\S]*?confirmButtonText: 'Create company'/);
    assert.match(box, /if \(answer === 'confirm'\) await save\(\{ create: true \}/);
    assert.match(box, /Link to this company/);
    assert.match(box, /Open company/);
    assert.match(box, /objectNameSingular: 'company'/);
    assert.match(box, /Check again/);
    // the name is approved before a company can be created, as in the person box
    assert.match(box, /matches\.name === null \? \(/);
    // the automatic line is the document's own mark, never about a link made in this box
    assert.match(box, /saved\.confirmedHere \? undefined : automaticWords\(companySetBy, attachOutcome\)/);
    // the page reads the step's code and hands it to the box
    const review = source('../../components/document-review.tsx');
    assert.match(review, /clientSetBy: true, attachOutcome: true/);
    assert.match(review, /attachOutcome=\{document\.attachOutcome\}/);
    assert.doesNotMatch(box, /createPerson|person-matches|confirm-person/);
  });
});
