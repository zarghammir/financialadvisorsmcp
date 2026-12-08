import { CoreApiClient } from 'twenty-client-sdk/core';

import { readReviewSealKey } from '../review/review-seal.ts';
import { answerClientPortfolio, type ClientPortfolioDependencies, type PortfolioFact } from './client-portfolio.ts';
import { fieldFilter } from './field-words.ts';
import { PERSON_FACT_SELECTION, toPersonFact } from './person-fact-read.ts';

const PAGE_SIZE = 200;
const MAX_FACTS = 3000;
const NAME_CHUNK = 100;

// const likeEscape = (text: string) => text.replace(/[\\%_]/g, '\\$&');
//
// // A line number finds its facts by code; words find them by their order in the field name.
// const fieldPattern = (field: string): string => {
//   const code = /\b\d{5}\b/.exec(field)?.[0];
//   if (code !== undefined) return `%${code}%`;
//   const words = field.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 1);
//   return `%${words.map(likeEscape).join('%')}%`;
// };
// #1256: words find their facts in any order, and a question about RRSP room finds the notice's
// RRSP statement (field-words.ts), so the read is never narrower than the match after it.

// The default token acts as the member who asked; answerClientPortfolio refuses before this when there is none.
const listFactsAsCaller: ClientPortfolioDependencies['listFactsAsCaller'] = async ({ field, year }) => {
  try {
    const caller = new CoreApiClient();
    const facts: PortfolioFact[] = [];
    let after: string | undefined;
    for (;;) {
      const { extractedFacts } = await caller.query({
        extractedFacts: {
          __args: {
            filter: {
              and: [
                { personId: { is: 'NOT_NULL' } },
                { status: { neq: 'REJECTED' } },
                // { fieldName: { ilike: fieldPattern(field) } },
                fieldFilter(field),
                ...(year === undefined ? [] : [{ valueYear: { eq: year } }]),
              ],
            },
            orderBy: [{ id: 'AscNullsLast' }],
            first: PAGE_SIZE,
            ...(after !== undefined ? { after } : {}),
          },
          pageInfo: { hasNextPage: true, endCursor: true },
          edges: { node: { ...PERSON_FACT_SELECTION, personId: true } },
        },
      });
      const edges: { node?: Record<string, unknown> }[] = extractedFacts?.edges ?? [];
      for (const edge of edges) {
        const fact = toPersonFact(edge.node);
        const personId = edge.node?.personId;
        if (fact !== undefined) facts.push({ ...fact, personId: typeof personId === 'string' ? personId : null });
      }
      const endCursor = extractedFacts?.pageInfo?.endCursor;
      if (extractedFacts?.pageInfo?.hasNextPage !== true || typeof endCursor !== 'string') return { facts, complete: true };
      if (facts.length >= MAX_FACTS) return { facts, complete: false };
      after = endCursor;
    }
  } catch (error) {
    // A GraphQL error can quote the request, so only its kind is logged.
    console.warn(`client_portfolio_read_refused ${error instanceof Error ? error.name : 'unknown'}`);
    return undefined;
  }
};

const namesAsCaller: ClientPortfolioDependencies['namesAsCaller'] = async (personIds) => {
  try {
    const caller = new CoreApiClient();
    const names = new Map<string, string>();
    for (let start = 0; start < personIds.length; start += NAME_CHUNK) {
      const chunk = personIds.slice(start, start + NAME_CHUNK);
      const { people } = await caller.query({
        people: {
          __args: { filter: { id: { in: [...chunk] } }, first: NAME_CHUNK },
          edges: { node: { id: true, name: { firstName: true, lastName: true } } },
        },
      });
      const edges: { node?: { id?: string; name?: { firstName?: string | null; lastName?: string | null } | null } }[] = people?.edges ?? [];
      for (const { node } of edges) {
        const name = `${node?.name?.firstName ?? ''} ${node?.name?.lastName ?? ''}`.trim();
        if (typeof node?.id === 'string' && name !== '') names.set(node.id, name);
      }
    }
    return names;
  } catch {
    return undefined;
  }
};

export const clientPortfolioTool = (input: unknown, context?: unknown) =>
  answerClientPortfolio({
    input,
    context,
    dependencies: { listFactsAsCaller, namesAsCaller, sealKey: readReviewSealKey(process.env) },
  });
