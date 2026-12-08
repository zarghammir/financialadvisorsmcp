// #998: the Review coverage line. Lines held only because a page couldn't be read are counted apart
// from the lines that were read and need a look, so one unread page doesn't swell the review count.
// #1007: lines off the CRA list (#1001) are rows in the values list too, each held or blank, so they
// are counted with the list's own: every held line once, in "need review" or "may be on page".
export type CoverageLines = {
  read?: readonly string[];
  held?: readonly string[];
  blank?: readonly string[];
  heldPageNotRead?: readonly string[];
  pagesNotRead?: readonly number[];
  offListHeld?: readonly string[];
  offListBlank?: readonly string[];
};

const counted = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

// the line codes to check: the list's held lines, then the off-list ones
export const linesToCheck = (lines: CoverageLines): string[] => [...(lines.held ?? []), ...(lines.offListHeld ?? [])];
export const blankLineCount = (lines: CoverageLines): number => (lines.blank?.length ?? 0) + (lines.offListBlank?.length ?? 0);

const unreadPageWords = (pages: readonly number[]): string =>
  pages.length === 0 ? 'a page that wasn’t read' : pages.length === 1 ? `page ${pages[0]}, which wasn’t read` : `pages ${pages.join(', ')}, which weren’t read`;

export const coverageSummary = (facts: number | undefined, lines: CoverageLines): string => {
  const parts = [
    counted(facts ?? 0, 'field', 'fields'),
    counted(lines.read?.length ?? 0, 'detected filled tax line', 'detected filled tax lines'),
    counted(linesToCheck(lines).length, 'tax line needs review', 'tax lines need review'),
  ];
  const onUnread = lines.heldPageNotRead?.length ?? 0;
  if (onUnread > 0) parts.push(`${onUnread} may be on ${unreadPageWords(lines.pagesNotRead ?? [])}`);
  return `Extraction coverage: ${parts.join(' · ')}`;
};

// #988's sentence under the coverage line, for the lines that may be on a page that wasn't read
export const linesNotReadWords = (count: number, pages: readonly number[]): string => {
  const them = count === 1 ? 'it' : 'they';
  const where = pages.length === 1 ? `Page ${pages[0]} couldn’t be read, so ${them} may be on it.` : `Pages ${pages.join(', ')} couldn’t be read, so ${them} may be on them.`;
  return `${counted(count, 'more tax line isn’t', 'more tax lines aren’t')} on the pages read. ${where} Check ${count === 1 ? 'it' : 'them'} there.`;
};

export const blankLinesWords = (lines: CoverageLines, notPrinted: number | undefined): string =>
  `${counted(blankLineCount(lines), 'blank tax line', 'blank tax lines')} · ${counted(notPrinted ?? 0, 'tax line', 'tax lines')} absent from this document.`;
