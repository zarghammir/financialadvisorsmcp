import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { COMPANY_OWNERS_FRONT_COMPONENT_ID, COMPANY_OWNERS_TAB_ID } from '../org-tree-ids.ts';
import {
  buildOrgTree,
  type Directory,
  linkOf,
  NO_PARTY_FIELD,
  type OrgFact,
  type OrgTree,
  ownersIntroWords,
  PARTY_CLASS_FIELD,
  PARTY_NAME_FIELD,
  PARTY_NUMBER_FIELD,
  PARTY_SHARE_FIELD,
  shareholdersFrom,
  totalsWords,
  YEAR_END_FIELD,
} from '../org-tree-model.ts';

// Synthetic only: made-up companies and people.
let nextId = 0;
const fact = (documentId: string, fieldName: string, value: string, partyIndex: number | null, more: Partial<OrgFact> = {}): OrgFact => ({
  id: `f${++nextId}`,
  fieldName,
  extractedValue: value,
  editedValue: null,
  status: 'APPROVED',
  holdReason: null,
  partyIndex,
  extractedDocumentId: documentId,
  pageNumber: 7,
  ...more,
});
// nameRow: the printed line the reader cites for the name; one line with two classes cites it twice
type Row = { name: string; pct?: string; shareClass?: string; number?: string; held?: boolean; heldShare?: boolean; nameRow?: number; namePage?: number; noBox?: boolean };
const t2 = (documentId: string, yearEnd: string, rows: readonly Row[]): OrgFact[] => [
  fact(documentId, YEAR_END_FIELD, yearEnd, null),
  ...rows.flatMap((row, index) => [
    fact(documentId, PARTY_NAME_FIELD, row.name, index + 1, {
      pageNumber: row.namePage ?? 7,
      ...(row.noBox === true ? {} : { boxX: 0.08, boxY: 0.2 + (row.nameRow ?? index) * 0.03, boxWidth: 0.3, boxHeight: 0.02 }),
      ...(row.held === true ? { status: 'PENDING', holdReason: 'name_unclear' } : {}),
    }),
    ...(row.pct === undefined ? [] : [fact(documentId, PARTY_SHARE_FIELD, row.pct, index + 1, row.heldShare === true ? { status: 'PENDING', holdReason: 'amount_unclear' } : {})]),
    ...(row.shareClass === undefined ? [] : [fact(documentId, PARTY_CLASS_FIELD, row.shareClass, index + 1)]),
    ...(row.number === undefined ? [] : [fact(documentId, PARTY_NUMBER_FIELD, row.number, index + 1)]),
  ]),
];

const DIRECTORY: Directory = {
  people: [
    { id: 'p-ines', firstName: 'Ines', lastName: 'Okafor' },
    { id: 'p-tomas-1', firstName: 'Tomas', lastName: 'Varga' },
    { id: 'p-tomas-2', firstName: 'Tomas', lastName: 'Varga' },
  ],
  companies: [
    { id: 'c-larch', name: 'Larch Point Ventures Ltd.', businessNumber: '100000001' },
    { id: 'c-fern', name: 'Fernbrook Holdings Inc.', businessNumber: '200000002RC0001' },
    { id: 'c-quill', name: 'Quillfield Trading Inc.', businessNumber: '300000003' },
    { id: 'c-maple', name: 'Maple Row Holdings Inc.', businessNumber: '400000004' },
  ],
};

const tree = async (factsByCompany: Readonly<Record<string, readonly OrgFact[]>>, maxChain?: number) =>
  buildOrgTree({ company: { id: 'c-larch', name: 'Larch Point Ventures Ltd.' }, directory: DIRECTORY, readFacts: async (id) => factsByCompany[id] ?? [], maxChain });
const asTree = (built: OrgTree) => {
  assert.equal(built.kind, 'tree');
  return built as Extract<OrgTree, { kind: 'tree' }>;
};
const targetsOf = (built: OrgTree, name: string) => [...asTree(built).tiles.values()].filter((tile) => tile.name === name).map((tile) => tile.target?.id ?? null);
const drawn = (built: OrgTree) => asTree(built).rows.map((row) => [row.heading, row.tiles.map((tile) => `${tile.name}: ${tile.word ?? 'This company'}`)]);

describe('a company’s shareholders, from its T2 Schedule 50 (#1052)', () => {
  it('the company sits at the bottom with its shareholders above it, each with its share and source', async () => {
    const built = await tree({
      'c-larch': t2('d1', '2024-12-31', [
        { name: 'Ines Okafor', pct: '40', shareClass: 'common' },
        { name: 'Fernbrook Holdings Inc.', pct: '60', shareClass: 'common', number: '200000002RC0001' },
      ]),
    });
    assert.deepEqual(drawn(built), [
      ['Shareholders', ['Fernbrook Holdings Inc.: Company · 60% common · 2024 T2', 'Ines Okafor: Person · 40% common · 2024 T2']],
      [null, ['Larch Point Ventures Ltd.: This company']],
    ]);
    assert.equal(ownersIntroWords(asTree(built)), '2 shareholders, read from the 2024 T2.');
    assert.deepEqual(asTree(built).totals, [], 'common adds to 100: nothing to say');
  });

  it('one holder printed once with two classes is one tile with both shares', async () => {
    const built = await tree({ 'c-larch': t2('d1', '2024-12-31', [{ name: 'Ines Okafor', pct: '30', shareClass: 'common' }, { name: 'INES  OKAFOR', pct: '100', shareClass: 'preferred', nameRow: 0 }]) });
    assert.deepEqual(drawn(built)[0], ['Shareholders', ['Ines Okafor: Person · 30% common, 100% preferred · 2024 T2']]);
    assert.deepEqual(targetsOf(built, 'Ines Okafor'), ['p-ines']);
  });

  it('two holders of one name, each printed on its own line, are two tiles (an estate freeze)', async () => {
    const built = await tree({
      'c-larch': t2('d1', '2024-12-31', [
        { name: 'Ines Okafor', pct: '100', shareClass: 'preferred' },
        { name: 'Ines Okafor', pct: '50', shareClass: 'common' },
        { name: 'Wren Ashby', pct: '50', shareClass: 'common' },
      ]),
    });
    assert.deepEqual(drawn(built)[0], [
      'Shareholders',
      ['Ines Okafor: Person · 100% preferred · 2024 T2', 'Ines Okafor: Person · 50% common · 2024 T2', 'Wren Ashby: Person · 50% common · 2024 T2'],
    ]);
    // one client has the name, but the return prints two people with it: neither tile opens her page
    assert.deepEqual(targetsOf(built, 'Ines Okafor'), [null, null]);
    assert.equal(ownersIntroWords(asTree(built)), '3 shareholders, read from the 2024 T2. None of these names is linked to a client yet, so their tiles don’t open.');
  });

  it('two holders of one name: a business number still links, the name alone never does', async () => {
    const built = await tree({
      'c-larch': t2('d1', '2024-12-31', [
        { name: 'Fernbrook Holdings Inc.', pct: '60', shareClass: 'common', number: '200000002RC0001' },
        { name: 'Fernbrook Holdings Inc.', pct: '40', shareClass: 'common' },
      ]),
    });
    assert.deepEqual(targetsOf(built, 'Fernbrook Holdings Inc.'), ['c-fern', null]);
  });

  it('NEGATIVE: the same box on another page, or a name with no box, never joins', async () => {
    const otherPage = await tree({ 'c-larch': t2('d1', '2024-12-31', [{ name: 'Ines Okafor', pct: '30', shareClass: 'common' }, { name: 'Ines Okafor', pct: '100', shareClass: 'preferred', nameRow: 0, namePage: 8 }]) });
    assert.deepEqual(drawn(otherPage)[0], ['Shareholders', ['Ines Okafor: Person · 100% preferred · 2024 T2', 'Ines Okafor: Person · 30% common · 2024 T2']]);
    const noBox = await tree({ 'c-larch': t2('d1', '2024-12-31', [{ name: 'Ines Okafor', pct: '30', shareClass: 'common', noBox: true }, { name: 'Ines Okafor', pct: '100', shareClass: 'preferred', noBox: true }]) });
    assert.deepEqual(drawn(noBox)[0], ['Shareholders', ['Ines Okafor: Person · 100% preferred · 2024 T2', 'Ines Okafor: Person · 30% common · 2024 T2']]);
  });

  it('a shareholder company with its own T2 here shows its own shareholders above it, as a chain', async () => {
    const built = await tree({
      'c-larch': t2('d1', '2024-12-31', [{ name: 'Fernbrook Holdings Inc.', pct: '100', shareClass: 'common', number: '200000002 RC 0009' }]),
      'c-fern': t2('d2', '2023-12-31', [{ name: 'Ines Okafor', pct: '100', shareClass: 'common' }]),
    });
    assert.deepEqual(drawn(built), [
      ['Their shareholders', ['Ines Okafor: Person · 100% common of Fernbrook Holdings Inc. · 2023 T2']],
      ['Shareholders', ['Fernbrook Holdings Inc.: Company · 100% common · 2024 T2']],
      [null, ['Larch Point Ventures Ltd.: This company']],
    ]);
  });

  it('a loop of owners stops where it would repeat, and a long chain stops at its cap; both say so', async () => {
    const loop = asTree(
      await tree({
        'c-larch': t2('d1', '2024-12-31', [{ name: 'Fernbrook Holdings Inc.', pct: '50', shareClass: 'common', number: '200000002' }]),
        'c-fern': t2('d2', '2024-12-31', [{ name: 'Larch Point Ventures Ltd.', pct: '50', shareClass: 'common', number: '100000001' }]),
      }),
    );
    assert.equal(loop.stopped, 'loop');
    assert.equal(loop.rows.length, 3);
    const capped = asTree(
      await tree(
        {
          'c-larch': t2('d1', '2024-12-31', [{ name: 'Fernbrook Holdings Inc.', pct: '100', shareClass: 'common', number: '200000002' }]),
          'c-fern': t2('d2', '2024-12-31', [{ name: 'Quillfield Trading Inc.', pct: '100', shareClass: 'common', number: '300000003' }]),
          'c-quill': t2('d3', '2024-12-31', [{ name: 'Ines Okafor', pct: '100', shareClass: 'common' }]),
        },
        1,
      ),
    );
    assert.equal(capped.stopped, 'depth');
    assert.deepEqual(
      capped.rows.map((row) => row.heading),
      ['Shareholders', null],
    );
  });

  it('only the latest T2 counts, and a rejected value is no value while an edit is the value', async () => {
    const built = await tree({
      'c-larch': [
        ...t2('d-old', '2022-12-31', [{ name: 'Old Owner', pct: '100', shareClass: 'common' }]),
        ...t2('d-new', '2024-12-31', [{ name: 'Ines Okafor', pct: '40', shareClass: 'common' }]),
        fact('d-new', PARTY_NAME_FIELD, 'Nobody Real', 2, { status: 'REJECTED' }),
        fact('d-new', PARTY_SHARE_FIELD, '90', 3, { status: 'EDITED', editedValue: '60' }),
        fact('d-new', PARTY_NAME_FIELD, 'Tomas Varga', 3),
      ],
    });
    assert.deepEqual(drawn(built)[0], ['Shareholders', ['Tomas Varga: Person · 60% · 2024 T2', 'Ines Okafor: Person · 40% common · 2024 T2']]);
  });

  it('NEGATIVE: two rows with one name and one class are two shareholders, never one tile', async () => {
    const built = asTree(await tree({ 'c-larch': t2('d1', '2024-12-31', [{ name: 'Jordan Lee', pct: '40', shareClass: 'common' }, { name: 'Jordan Lee', pct: '60', shareClass: 'common' }]) }));
    assert.deepEqual(drawn(built)[0], ['Shareholders', ['Jordan Lee: Person · 60% common · 2024 T2', 'Jordan Lee: Person · 40% common · 2024 T2']]);
    assert.equal(built.holders, 2);
    assert.equal(new Set(built.rows[0].tiles.map((tile) => tile.id)).size, 2);
  });

  it('NEGATIVE: two companies with one name but different business numbers are two shareholders', async () => {
    const built = await tree({
      'c-larch': t2('d1', '2024-12-31', [
        { name: 'Birch Lane Inc.', pct: '50', shareClass: 'common', number: '500000005' },
        { name: 'Birch Lane Inc.', pct: '50', shareClass: 'preferred', number: '600000006' },
      ]),
    });
    assert.equal(asTree(built).holders, 2);
  });

  it('a share waiting in Review is marked on the value itself, and a holder with no share says so', async () => {
    const built = await tree({ 'c-larch': t2('d1', '2024-12-31', [{ name: 'Sam Roe', pct: '55', shareClass: 'common', heldShare: true }, { name: 'Ann Poe', shareClass: 'common' }]) });
    assert.deepEqual(drawn(built)[0], ['Shareholders', ['Sam Roe: Person · 55% common (to check) · 2024 T2', 'Ann Poe: Person · share not read · 2024 T2']]);
    const sam = [...asTree(built).tiles.values()].find((tile) => tile.name === 'Sam Roe');
    assert.equal(sam?.check?.documentId, 'd1', 'the held share is what Check it opens');
  });

  it('a class other than common or preferred, as an advisor edited it, is kept', async () => {
    const built = await tree({ 'c-larch': t2('d1', '2024-12-31', [{ name: 'Bo Kay', pct: '30', shareClass: 'Class A' }]) });
    assert.deepEqual(drawn(built)[0], ['Shareholders', ['Bo Kay: Person · 30% Class A · 2024 T2']]);
  });

  it('shares of a class that don’t add to 100% are said once; a held or unread share says nothing', async () => {
    const short = asTree(await tree({ 'c-larch': t2('d1', '2024-12-31', [{ name: 'Ines Okafor', pct: '40', shareClass: 'common' }, { name: 'Bo Kay', pct: '30', shareClass: 'common' }]) }));
    assert.equal(totalsWords(short.totals), 'The listed shares add to 70% common. Schedule 50 lists only holders of 10% or more.');
    const over = asTree(await tree({ 'c-larch': t2('d1', '2024-12-31', [{ name: 'Ines Okafor', pct: '60', shareClass: 'common' }, { name: 'Bo Kay', pct: '50.5', shareClass: 'common' }]) }));
    assert.equal(totalsWords(over.totals), 'The listed shares add to 110.5% common. Over 100% is a misread: check the T2.');
    const two = asTree(await tree({ 'c-larch': t2('d1', '2024-12-31', [{ name: 'Ines Okafor', pct: '70', shareClass: 'common' }, { name: 'Bo Kay', pct: '20', shareClass: 'Class A' }]) }));
    assert.equal(totalsWords(two.totals), 'The listed shares add to 70% common and 20% Class A. Schedule 50 lists only holders of 10% or more.', 'said once for every class');
    assert.equal(totalsWords([]), null);
    const held = asTree(await tree({ 'c-larch': t2('d1', '2024-12-31', [{ name: 'Ines Okafor', pct: '40', shareClass: 'common', heldShare: true }, { name: 'Bo Kay', pct: '30', shareClass: 'common' }]) }));
    assert.deepEqual(held.totals, []);
    const unread = asTree(await tree({ 'c-larch': t2('d1', '2024-12-31', [{ name: 'Ines Okafor', pct: '40', shareClass: 'common' }, { name: 'Bo Kay', shareClass: 'common' }]) }));
    assert.deepEqual(unread.totals.filter((total) => total.shareClass === 'common'), []);
  });
});

describe('a shareholder tile links only on one exact name, and never makes a record (#1052)', () => {
  const byName = (name: string) => linkOf({ name, numbered: false, root: null }, DIRECTORY);

  it('links a person or a company when exactly one has the same folded name', () => {
    assert.deepEqual(byName('INES OKAFOR'), { target: { objectNameSingular: 'person', id: 'p-ines' }, byNumber: false });
    assert.deepEqual(byName('Fernbrook Holdings Inc'), { target: { objectNameSingular: 'company', id: 'c-fern' }, byNumber: false });
  });

  it('NEGATIVE: two clients with the name, a near name or no name links nothing', () => {
    assert.equal(byName('Tomas Varga'), null);
    assert.equal(byName('Fernbrook Holdings Ltd.'), null);
    assert.equal(byName('Ines Okafor-Reyes'), null);
    assert.equal(byName(' '), null);
  });

  it('a row with a business number links only to the company with that number, whatever the names say', () => {
    assert.deepEqual(linkOf({ name: 'Some Other Name Inc.', numbered: true, root: '200000002' }, DIRECTORY), { target: { objectNameSingular: 'company', id: 'c-fern' }, byNumber: true });
    assert.equal(linkOf({ name: 'Fernbrook Holdings Inc.', numbered: true, root: '999999999' }, DIRECTORY), null, 'a namesake with another number is not this company');
    assert.equal(linkOf({ name: 'Fernbrook Holdings Inc.', numbered: true, root: null }, DIRECTORY), null, 'a number that does not read links nothing');
  });

  it('NEGATIVE: a namesake client company is never chained upward: by another number not at all, by name alone no further', async () => {
    const namesake = asTree(
      await tree({
        'c-larch': t2('d1', '2024-12-31', [{ name: 'Maple Row Holdings Inc.', pct: '100', shareClass: 'common', number: '111111118RC0001' }]),
        'c-maple': t2('d2', '2024-12-31', [{ name: 'Pat Doe', pct: '100', shareClass: 'common' }]),
      }),
    );
    assert.deepEqual(drawn(namesake), [
      ['Shareholders', ['Maple Row Holdings Inc.: Company · 100% common · 2024 T2']],
      [null, ['Larch Point Ventures Ltd.: This company']],
    ]);
    assert.equal([...namesake.tiles.values()].find((tile) => tile.name === 'Maple Row Holdings Inc.')?.target, null);
    const nameOnly = asTree(
      await tree({
        'c-larch': t2('d1', '2024-12-31', [{ name: 'Maple Row Holdings Inc.', pct: '100', shareClass: 'common' }]),
        'c-maple': t2('d2', '2024-12-31', [{ name: 'Pat Doe', pct: '100', shareClass: 'common' }]),
      }),
    );
    assert.equal(nameOnly.rows.length, 2, 'no row above: a name alone never leads further up');
    assert.equal(nameOnly.stopped, null);
    const itself = asTree(await tree({ 'c-larch': t2('d1', '2024-12-31', [{ name: 'Larch Point Ventures Ltd.', pct: '100', shareClass: 'common' }]) }));
    assert.equal(itself.stopped, 'loop', 'a company read as its own shareholder, even by name, is said');
    assert.deepEqual([...nameOnly.tiles.values()].find((tile) => tile.name === 'Maple Row Holdings Inc.')?.target, { objectNameSingular: 'company', id: 'c-maple' });
  });

  it('the intro counts the shareholders not linked yet, once, instead of every tile saying it', async () => {
    const one = asTree(await tree({ 'c-larch': t2('d1', '2024-12-31', [{ name: 'Ines Okafor', pct: '60', shareClass: 'common' }, { name: 'Wren Ashby', pct: '40', shareClass: 'common' }]) }));
    assert.equal(ownersIntroWords(one), '2 shareholders, read from the 2024 T2. 1 name here isn’t linked to a client yet, so its tile doesn’t open.');
    const none = asTree(await tree({ 'c-larch': t2('d1', '2024-12-31', [{ name: 'Wren Ashby', pct: '60', shareClass: 'common' }, { name: 'Tomas Varga', pct: '40', shareClass: 'common' }]) }));
    assert.equal(ownersIntroWords(none), '2 shareholders, read from the 2024 T2. None of these names is linked to a client yet, so their tiles don’t open.');
    const chained = asTree(
      await tree({
        'c-larch': t2('d1', '2024-12-31', [{ name: 'Fernbrook Holdings Inc.', pct: '60', shareClass: 'common', number: '200000002' }, { name: 'Wren Ashby', pct: '40', shareClass: 'common' }]),
        'c-fern': t2('d2', '2024-12-31', [{ name: 'Pat Doe', pct: '100', shareClass: 'common' }]),
      }),
    );
    assert.equal(ownersIntroWords(chained), '2 shareholders, read from the 2024 T2. 2 names here aren’t linked to a client yet, so their tiles don’t open.', 'names up the chain count too');
  });

  it('an unlinked or held shareholder keeps what its tile needs: no target, or the fact to check', async () => {
    const built = asTree(await tree({ 'c-larch': t2('d1', '2024-12-31', [{ name: 'Tomas Varga', pct: '50', shareClass: 'common', held: true }, { name: 'Ines Okafor', pct: '50', shareClass: 'common' }]) }));
    const tiles = [...built.tiles.values()];
    const tomas = tiles.find((tile) => tile.name === 'Tomas Varga');
    assert.equal(tomas?.target, null);
    assert.equal(tomas?.check?.documentId, 'd1');
    assert.equal(tomas?.check?.pageNumber, 7);
    assert.deepEqual(tiles.find((tile) => tile.name === 'Ines Okafor'), { name: 'Ines Okafor', target: { objectNameSingular: 'person', id: 'p-ines' }, check: null });
  });

  it('nothing read is the empty state, and a read Schedule 50 with no holder points at its note', async () => {
    assert.deepEqual(await tree({}), { kind: 'empty', noneRead: null });
    const noneRead = fact('d1', NO_PARTY_FIELD, '', null, { status: 'PENDING', holdReason: 'no_party_read' });
    assert.deepEqual(await tree({ 'c-larch': [noneRead] }), { kind: 'empty', noneRead: { documentId: 'd1', factId: noneRead.id, pageNumber: 7 } });
    assert.equal(shareholdersFrom([]), null);
  });
});

describe('the company page’s Shareholders tab is built from the kit and only reads (#1052)', () => {
  const source = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
  const widget = source('components/company-owners.front-component.tsx');

  it('reads each value’s page and box, which tell one printed name from two (#1060)', () => {
    assert.match(widget, /pageNumber: true, boxX: true, boxY: true, boxWidth: true, boxHeight: true/);
  });

  it('no raw control, no literal colour, no borderless action, no kit Callout drawn directly', () => {
    assert.doesNotMatch(widget, /<(button|input|select|textarea)[\s>]/);
    assert.doesNotMatch(widget, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
    assert.doesNotMatch(widget, /variant="(ghost|link|soft)"|tertiary/);
    assert.doesNotMatch(widget, /<Callout[\s>]|twenty-ui\/components\/feedback/);
    assert.match(widget, /<FamilyTree [^>]*canOpen=\{canOpen\} footer=\{footer\}/);
    assert.doesNotMatch(widget, /Not linked yet/, 'said once in the intro, not on each tile');
    assert.match(widget, /return target !== null && target\.id !== companyId;/, 'a loop back to this company is a plain tile, never a link to this same page');
  });

  it('NEGATIVE: reads only: no create, update or delete, and nothing made from a SIN', () => {
    assert.doesNotMatch(widget, /mutation|create[A-Z]|update[A-Z]|delete[A-Z]/);
    assert.doesNotMatch(widget, /sinFingerprint|socialInsurance|\bsin:/i);
  });

  it('the tab is added to Twenty’s own Company page, after Home and before Timeline', () => {
    const tab = source('page-layout-tabs/company-owners.page-layout-tab.ts');
    assert.match(tab, /pageLayoutUniversalIdentifier: STANDARD_PAGE_LAYOUT_UNIVERSAL_IDENTIFIERS\.companyRecordPage\.universalIdentifier/);
    assert.match(tab, /universalIdentifier: COMPANY_OWNERS_TAB_ID,/);
    assert.match(tab, /frontComponentUniversalIdentifier: COMPANY_OWNERS_FRONT_COMPONENT_ID,/);
    const position = Number(/position: (\d+),/.exec(tab)?.[1]);
    assert.ok(position > 10 && position < 20, String(position));
    for (const layout of readdirSync(new URL('../../page-layouts/', import.meta.url))) assert.doesNotMatch(source(`page-layouts/${layout}`), /companyRecordPage/, layout);
    assert.notEqual(COMPANY_OWNERS_TAB_ID, COMPANY_OWNERS_FRONT_COMPONENT_ID);
  });

  it('the model is safe for the browser bundle', () => {
    const imports = source('company/org-tree-model.ts').split('\n').filter((line) => line.startsWith('import'));
    assert.deepEqual(imports, [
      "import { type TreeRow, type TreeTile } from '../clients/clients-model.ts';",
      "import { foldName, ORG_SUFFIXES } from './company-name.ts';",
      "import { businessNumberRoot } from './match-company.ts';",
    ]);
    assert.doesNotMatch(source('company/match-company.ts').split('\n').filter((line) => line.startsWith('import')).join('\n'), /twenty-sdk|twenty-client-sdk|node:/);
  });
});
