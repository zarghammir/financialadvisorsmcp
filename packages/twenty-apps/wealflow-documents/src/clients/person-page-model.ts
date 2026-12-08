// No server imports here: the person page's widget bundles this file into the browser.
// #626: what the "Family and links" part of a person's page says.
import { type ClientCard, memberDetailWords, peopleWords, type TreeRow, type TreeTile } from './clients-model.ts';

export const THIS_CLIENT = 'This client';

export type FamilyListRow = { id: string; name: string; words: string; toCheck: number };

// The same people as the tree, as rows: everyone but the person whose page it is, oldest generation first.
export const familyListRows = (rows: readonly TreeRow[], personId: string): FamilyListRow[] =>
  rows
    .flatMap((treeRow) => treeRow.tiles)
    .filter((tile: TreeTile) => tile.id !== personId)
    .map((tile) => ({ id: tile.id, name: tile.name, words: [tile.word ?? '', memberDetailWords(tile)].filter((part) => part !== '').join(' · '), toCheck: tile.toCheck }));

export const familyIntroWords = (card: ClientCard): string =>
  card.members.length === 1
    ? 'No confirmed family ties yet. A tie shows here once someone confirms it.'
    : `${peopleWords(card.members.length)} joined by confirmed ties. Choose someone to open their page.`;
