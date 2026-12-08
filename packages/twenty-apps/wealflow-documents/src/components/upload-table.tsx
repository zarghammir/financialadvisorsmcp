import { type CSSProperties } from 'react';
import { IconFileText } from 'twenty-ui/icon';
import { Text } from 'twenty-ui/primitives/typography';
import { themeCssVariables } from 'twenty-ui/theme';

import { type UploadGroup } from '../upload/upload-widget-model';
import { WEALFLOW_THEME, type WealflowTheme } from './wealflow-theme';

// The Upload table's pieces, shared with Check answers so both lists read the same.

// A 10px square beside each status word: filled is a state reached, outlined is one still waiting.
const OUTLINED: readonly UploadGroup[] = ['needsClient', 'pickType', 'waiting'];
const STATUS_SLOTS: Record<UploadGroup, keyof WealflowTheme['look']['status']> = {
  needsClient: 'needsClient',
  pickType: 'pickType',
  stopped: 'stopped',
  toCheck: 'needsReview',
  reading: 'reading',
  waiting: 'waiting',
  filed: 'done',
};
export const StatusMark = ({ group }: { group: UploadGroup }) => {
  const { mark, status } = WEALFLOW_THEME.look;
  const tone = mark[status[STATUS_SLOTS[group]]];
  const outlined = OUTLINED.includes(group);
  return <span aria-hidden data-status-mark={group} style={{ ...uploadStyle().mark, background: outlined ? 'transparent' : tone, borderColor: tone }} />;
};

type FileWordsProps = { name: string; documentWords: string; fileLine: string };

export const FileWords = ({ name, documentWords, fileLine }: FileWordsProps) => (
  <span style={uploadStyle().fileWords}>
    <span style={uploadStyle().fileName}>
      <IconFileText size={16} aria-hidden style={uploadStyle().fileIcon} />
      <Text weight="medium" color="primary" style={uploadStyle().wrapping}>
        {name}
      </Text>
    </span>
    {/* the Document column's words, for a table too narrow to show it */}
    {documentWords !== '—' && (
      <Text data-narrow-only color="secondary" style={uploadStyle().wrapping}>
        {documentWords}
      </Text>
    )}
    {fileLine !== '' && (
      <Text color="secondary" size="sm" style={uploadStyle().wrapping}>
        {fileLine}
      </Text>
    )}
  </span>
);

// Named, so the screens that share these styles are typed without spelling out the whole object.
type UploadStyleName =
  | 'frame' | 'stack' | 'head' | 'headActions' | 'dropBar' | 'dropBig'
  | 'dropIcon' | 'dropWords' | 'drawnOnly' | 'problem' | 'skeletonRow' | 'tabs'
  | 'tabCount' | 'tools' | 'search' | 'sortGroup' | 'bulk' | 'grow'
  | 'removedLine' | 'noMatch' | 'tableFrame' | 'table' | 'headCell' | 'row'
  | 'cell' | 'checkCell' | 'checkTarget' | 'clientColumn' | 'statusColumn' | 'actionCell'
  | 'rowButton' | 'fileWords' | 'fileName' | 'fileIcon' | 'status' | 'mark'
  | 'copyPicker' | 'wrapping';
type UploadStyles = Record<UploadStyleName, CSSProperties>;

// Built on first render, not on load: Twenty's CLI loads this file with the kit stood in by a
// stub to read the manifest, and a kit value touched at load would drop the screen from the app.
const buildStyles = (): UploadStyles => {
  const { spacing, radius, font, color, look } = WEALFLOW_THEME;
  // the drop box keeps Twenty's strong dashed edge a reviewer approved; the theme has no slot for it yet
  const { border } = themeCssVariables;
  const drop: CSSProperties = {
    position: 'relative',
    display: 'flex',
    alignItems: 'center',
    gap: spacing[3],
    border: `1px dashed ${border.color.strong}`,
    borderRadius: look.card.radius,
    background: look.card.background,
    backdropFilter: 'blur(20px) saturate(170%)',
    WebkitBackdropFilter: 'blur(20px) saturate(170%)',
    boxShadow: 'inset 0 1px 0 color-mix(in srgb, white 14%, transparent), 0 8px 30px color-mix(in srgb, black 22%, transparent)',
    boxSizing: 'border-box',
    minWidth: 0,
  };
  const iconCircle: CSSProperties = {
    display: 'grid',
    placeItems: 'center',
    flex: 'none',
    width: 40,
    height: 40,
    borderRadius: '50%',
    background: color.background,
    border: `1px solid ${color.line}`,
    color: color.text,
  };
  return {
    frame: { display: 'flex', flexDirection: 'column', gap: spacing[4], padding: spacing[4], minWidth: 0, boxSizing: 'border-box' },
    stack: { display: 'flex', flexDirection: 'column', gap: spacing[2], minWidth: 0 },
    head: { display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', justifyContent: 'space-between', gap: spacing[3], minWidth: 0 },
    headActions: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: spacing[2] },
    dropBar: { ...drop, flexWrap: 'wrap', padding: `${spacing[3]} ${spacing[4]}` },
    dropBig: { ...drop, flexDirection: 'column', justifyContent: 'center', textAlign: 'center', gap: spacing[2], padding: `${spacing[12]} ${spacing[4]}` },
    dropIcon: iconCircle,
    dropWords: { display: 'flex', flexDirection: 'column', flex: '1 1 12rem', minWidth: 0 },
    drawnOnly: { pointerEvents: 'none' },
    problem: { ...drop, borderStyle: 'solid', borderColor: color.line, background: color.background, flexDirection: 'column', textAlign: 'center', gap: spacing[2], padding: `${spacing[10]} ${spacing[4]}` },
    skeletonRow: { display: 'flex', gap: spacing[4], alignItems: 'center', height: look.row.height },
    tabs: { display: 'flex', flexWrap: 'wrap', columnGap: spacing[1], minWidth: 0, borderBottom: `1px solid ${look.row.divider}` },
    tabCount: { fontWeight: themeCssVariables.font.weight.semiBold, fontVariantNumeric: 'tabular-nums', marginInlineStart: spacing[1] },
    tools: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: spacing[2], minWidth: 0 },
    search: { flex: '1 1 16rem', maxWidth: 360, minWidth: 0 },
    sortGroup: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: spacing[2] },
    // sticky so the actions stay in reach down a long list; the selected-row tone, not an inverted bar, keeps Twenty's buttons readable
    bulk: {
      position: 'sticky',
      top: 0,
      zIndex: 200,
      display: 'flex',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: spacing[2],
      padding: `${spacing[2]} ${spacing[3]}`,
      borderRadius: radius.md,
      background: look.row.selected,
    },
    grow: { flex: '1 1 auto' },
    removedLine: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: spacing[2] },
    noMatch: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: spacing[2], padding: spacing[4], border: `1px solid ${look.card.edge}`, borderRadius: look.card.radius },
    // the row slots reach the hover and selected rules in upload-widget.css through these two variables
    tableFrame: {
      minWidth: 0,
      border: `1px solid ${look.card.edge}`,
      borderRadius: look.card.radius,
      background: look.card.background,
      overflow: 'hidden',
      '--upload-row-hover': look.row.hover,
      '--upload-row-selected': look.row.selected,
    } as CSSProperties,
    table: { width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed' },
    headCell: {
      height: look.row.height,
      padding: `0 ${spacing[2]}`,
      textAlign: 'left',
      fontSize: font.size.sm,
      fontWeight: look.row.headerWeight,
      color: look.row.headerColor,
      borderBottom: `1px solid ${look.row.divider}`,
      whiteSpace: 'nowrap',
    },
    row: { borderTop: `1px solid ${look.row.divider}` },
    cell: { height: 48, padding: `0 ${spacing[2]}`, verticalAlign: 'middle', overflow: 'hidden' },
    checkCell: { width: 44, padding: 0, verticalAlign: 'middle' },
    checkTarget: { display: 'flex', alignItems: 'center', justifyContent: 'center', width: 44, minHeight: 44, cursor: 'pointer' },
    clientColumn: { width: '20%' },
    statusColumn: { width: 216 },
    actionCell: { width: 176, whiteSpace: 'nowrap', textAlign: 'right' },
    rowButton: { display: 'flex', width: '100%', height: 'auto', minHeight: 44, minWidth: 0, padding: `${spacing[1]} ${spacing[1]}`, justifyContent: 'flex-start', textAlign: 'left' },
    fileWords: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2, minWidth: 0, width: '100%', whiteSpace: 'normal' },
    fileName: { display: 'flex', alignItems: 'center', gap: spacing[2], minWidth: 0, maxWidth: '100%' },
    fileIcon: { flex: 'none', color: color.textSecondary },
    status: { display: 'inline-flex', alignItems: 'center', gap: spacing[2], minWidth: 0, maxWidth: '100%' },
    mark: { display: 'inline-block', flex: 'none', width: 10, height: 10, borderRadius: 3, borderWidth: 1.5, borderStyle: 'solid', boxSizing: 'border-box' },
    copyPicker: { position: 'relative', display: 'inline-flex' },
    wrapping: { whiteSpace: 'normal', overflowWrap: 'anywhere', minWidth: 0 },
  } satisfies Record<string, CSSProperties>;
};

let builtStyles: UploadStyles | undefined;
export const uploadStyle = (): UploadStyles => (builtStyles ??= buildStyles());
