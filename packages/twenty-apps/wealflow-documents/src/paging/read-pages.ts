// No server imports here: the facts pane bundles this file into the browser.
//
// Twenty gives at most 200 rows a page (QUERY_MAX_RECORDS) whatever `first` asks, so a list is read page by
// page (#779, #783). `complete` is true only when the last page said there is nothing more. A page that says
// "more" with no cursor, and a list that runs past maxPages, are incomplete, so callers fail closed.
export type PageAnswer<TNode> = { nodes: TNode[]; hasNextPage: unknown; endCursor: unknown };

export const readAllPages = async <TNode>(
  readPage: (after: string | undefined) => Promise<PageAnswer<TNode> | undefined>,
  maxPages: number,
): Promise<{ nodes: TNode[]; complete: boolean } | undefined> => {
  const nodes: TNode[] = [];
  let after: string | undefined;
  for (let page = 0; page < maxPages; page += 1) {
    const answer = await readPage(after);
    // A page the caller can't read makes the whole read unreadable, never a short list.
    if (answer === undefined) return undefined;
    nodes.push(...answer.nodes);
    if (answer.hasNextPage !== true) return { nodes, complete: true };
    if (typeof answer.endCursor !== 'string' || answer.endCursor === '') return { nodes, complete: false };
    after = answer.endCursor;
  }
  return { nodes, complete: false };
};
