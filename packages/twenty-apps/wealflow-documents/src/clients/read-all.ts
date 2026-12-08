// No server imports here: the Clients page and the person page bundle this file into the browser.
export const PAGE_SIZE = 200;
// Past this a screen says it is not showing everything, instead of reading without end.
export const MAX_PAGES = 10;

export type Page<TNode> = { edges?: { node: TNode }[]; pageInfo?: { hasNextPage?: boolean; endCursor?: string | null } };
export type Read<TNode> = { nodes: TNode[]; complete: boolean };

export const readAll = async <TNode>(readPage: (after: string | undefined) => Promise<Page<TNode> | undefined>): Promise<Read<TNode>> => {
  const nodes: TNode[] = [];
  let after: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const result = await readPage(after);
    nodes.push(...(result?.edges ?? []).map((edge) => edge.node));
    after = result?.pageInfo?.endCursor ?? undefined;
    if (result?.pageInfo?.hasNextPage !== true || after === undefined) return { nodes, complete: true };
  }
  return { nodes, complete: false };
};

// Past this many steps out from a person a screen says someone may be missing.
export const MAX_RINGS = 8;

type Tied = { id: string; personId?: string | null; relativeId?: string | null };

// One person's family without reading every tie: the ties that touch them, then the ties that
// touch the people those name, until a ring adds nobody new.
export const walkTies = async <TTie extends Tied>(personId: string, readTouching: (ids: string[]) => Promise<Read<TTie>>): Promise<Read<TTie>> => {
  const ties = new Map<string, TTie>();
  const seen = new Set([personId]);
  let ring = [personId];
  let complete = true;
  for (let step = 0; ring.length > 0; step++) {
    if (step === MAX_RINGS) return { nodes: [...ties.values()], complete: false };
    const read = await readTouching(ring);
    complete &&= read.complete;
    ring = [];
    for (const tie of read.nodes) {
      ties.set(tie.id, tie);
      for (const id of [tie.personId, tie.relativeId]) {
        if (!id || seen.has(id)) continue;
        seen.add(id);
        ring.push(id);
      }
    }
  }
  return { nodes: [...ties.values()], complete };
};

export const paging = (after: string | undefined) => ({ first: PAGE_SIZE, orderBy: [{ id: 'AscNullsLast' }], ...(after === undefined ? {} : { after }) });

export const PAGE_INFO = { hasNextPage: true, endCursor: true };
