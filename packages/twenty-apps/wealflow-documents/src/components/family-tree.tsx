import { type CSSProperties, type ReactNode } from 'react';
import { Button } from 'twenty-ui/primitives/input';
import { Text } from 'twenty-ui/primitives/typography';
import { themeCssVariables } from 'twenty-ui/theme';

import { memberDetailWords, toCheckWords, type TreeRow, type TreeTile } from '../clients/clients-model';

type FamilyTreeProps = {
  label: string;
  rows: readonly TreeRow[];
  // what the tile of the person the tree is drawn around says
  leadWord: string;
  // the person whose page this already is: their tile is drawn plain, not as a button
  currentId?: string;
  onOpen: (personId: string) => void;
  // false for a tile with nowhere to go: it is drawn plain, not as a button
  canOpen?: (tile: TreeTile) => boolean;
  // controls under a tile: such a tile is drawn plain, as a button never holds another
  footer?: (tile: TreeTile) => ReactNode;
};

type TileWordsProps = { tile: TreeTile; leadWord: string };

const TileWords = ({ tile, leadWord }: TileWordsProps) => (
  <span style={style().tileWords}>
    <Text weight="medium" color="primary">
      {tile.name}
    </Text>
    <Text color="secondary">{[tile.word ?? leadWord, memberDetailWords(tile)].filter((part) => part !== '').join(' · ')}</Text>
    {tile.toCheck > 0 && <Text color="secondary">{toCheckWords(tile.toCheck)}</Text>}
  </span>
);

// One row a generation, oldest on top. A tile is a button that opens that person.
export const FamilyTree = ({ label, rows, leadWord, currentId, onOpen, canOpen, footer }: FamilyTreeProps) => (
  <ol aria-label={label} style={style().tree}>
    {rows.map((row, index) => (
      <li key={row.generation} style={style().treeRow}>
        {index > 0 && <span aria-hidden style={style().treeLine} />}
        {row.heading !== null && <Text color="secondary">{row.heading}</Text>}
        <div style={style().tiles}>
          {row.tiles.map((tile) =>
            tile.id === currentId ? (
              <div key={tile.id} aria-current="page" style={style().plainTile}>
                <TileWords tile={tile} leadWord={leadWord} />
              </div>
            ) : canOpen?.(tile) === false || (footer?.(tile) ?? null) !== null ? (
              <div key={tile.id} style={style().footedTile}>
                <TileWords tile={tile} leadWord={leadWord} />
                {footer?.(tile)}
              </div>
            ) : (
              <Button key={tile.id} variant="outline" style={style().tile} onClick={() => onOpen(tile.id)}>
                <TileWords tile={tile} leadWord={leadWord} />
              </Button>
            ),
          )}
        </div>
      </li>
    ))}
  </ol>
);

// Built on first render, not on load: Twenty's CLI loads screens with the kit stood in by a stub.
const buildStyles = () => {
  const { spacing, border } = themeCssVariables;
  return {
    tree: { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', alignItems: 'center' },
    treeRow: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: spacing[2], width: '100%' },
    treeLine: { width: 1, height: spacing[6], background: border.color.strong },
    tiles: { display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: spacing[3], width: '100%' },
    tile: { height: 'auto', padding: `${spacing[2]} ${spacing[4]}`, flex: '0 1 220px', minWidth: 0, justifyContent: 'flex-start', textAlign: 'left' },
    plainTile: { display: 'flex', boxSizing: 'border-box', padding: `${spacing[2]} ${spacing[4]}`, flex: '0 1 220px', minWidth: 0, border: `1px dashed ${border.color.strong}`, borderRadius: border.radius.sm },
    footedTile: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: spacing[2], boxSizing: 'border-box', padding: `${spacing[2]} ${spacing[4]}`, flex: '0 1 220px', minWidth: 0, border: `1px solid ${border.color.strong}`, borderRadius: border.radius.sm },
    tileWords: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', minWidth: 0, whiteSpace: 'normal', overflowWrap: 'anywhere' },
  } satisfies Record<string, CSSProperties>;
};

let builtStyles: ReturnType<typeof buildStyles> | undefined;
const style = () => (builtStyles ??= buildStyles());
