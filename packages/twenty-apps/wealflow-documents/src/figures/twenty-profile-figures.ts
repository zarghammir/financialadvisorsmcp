import { CoreApiClient } from 'twenty-client-sdk/core';
import { type RoutePayload } from 'twenty-sdk/define';

import { PERSON_FACT_SELECTION, toPersonFact } from '../client-values/person-fact-read.ts';
import { readReviewSealKey } from '../review/review-seal.ts';
import { type FiguresDependencies, type FiguresRead, handleProfileFiguresRequest } from './figures-request.ts';
import { type FigureFact } from './profile-figures.ts';

const PAGE_SIZE = 200;
const MAX_FACTS = 1600;

export const FIGURE_FACT_SELECTION = { ...PERSON_FACT_SELECTION, holdReason: true } as const;

export const figuresFilter = ({ subject, recordId, exact, starts }: FiguresRead) => ({
  and: [
    subject === 'person' ? { personId: { eq: recordId } } : { companyId: { eq: recordId } },
    {
      or: [
        ...(exact.length > 0 ? [{ fieldName: { in: exact } }] : []),
        ...starts.map((start) => ({ fieldName: { like: `${start}%` } })),
      ],
    },
  ],
});

export const toFigureFact = (node: Record<string, unknown> | undefined): FigureFact | undefined => {
  const fact = toPersonFact(node);
  if (fact === undefined) return undefined;
  const holdReason = node?.holdReason;
  return { ...fact, holdReason: typeof holdReason === 'string' && holdReason !== '' ? holdReason : null };
};

type Query = (request: unknown) => Promise<Record<string, unknown>>;

export const listFactsWith =
  (query: Query): FiguresDependencies['listFactsAsCaller'] =>
  async (read) => {
    try {
      const facts: FigureFact[] = [];
      let after: string | undefined;
      for (;;) {
        const { extractedFacts } = (await query({
          extractedFacts: {
            __args: {
              filter: figuresFilter(read),
              orderBy: [{ id: 'AscNullsLast' }],
              first: PAGE_SIZE,
              ...(after !== undefined ? { after } : {}),
            },
            pageInfo: { hasNextPage: true, endCursor: true },
            edges: { node: FIGURE_FACT_SELECTION },
          },
        })) as { extractedFacts?: { edges?: { node?: Record<string, unknown> }[]; pageInfo?: { hasNextPage?: boolean; endCursor?: unknown } } };
        for (const edge of extractedFacts?.edges ?? []) {
          const fact = toFigureFact(edge.node);
          if (fact !== undefined) facts.push(fact);
        }
        const endCursor = extractedFacts?.pageInfo?.endCursor;
        if (extractedFacts?.pageInfo?.hasNextPage !== true || typeof endCursor !== 'string') return { facts, complete: true };
        if (facts.length >= MAX_FACTS) return { facts, complete: false };
        after = endCursor;
      }
    } catch (error) {
      // A GraphQL error can quote the request, so only its kind is logged.
      console.warn(`profile_figures_read_refused ${error instanceof Error ? error.name : 'unknown'}`);
      return undefined;
    }
  };

// The actor comes only from Twenty's execution context; in a route the default token acts as that member.
export const profileFiguresRoute = (event: RoutePayload, context?: { workspaceMemberId?: string | null }) => {
  const caller = new CoreApiClient();
  return handleProfileFiguresRequest({
    body: event.body,
    actorId: context?.workspaceMemberId ?? null,
    dependencies: {
      listFactsAsCaller: listFactsWith(async (request) => (await caller.query(request as never)) as Record<string, unknown>),
      sealKey: readReviewSealKey(process.env),
    },
  });
};
