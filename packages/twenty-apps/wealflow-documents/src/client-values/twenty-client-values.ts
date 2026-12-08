import { CoreApiClient } from 'twenty-client-sdk/core';

import { readReviewSealKey } from '../review/review-seal.ts';
import { answerClientValues, type ClientValuesDependencies, type PersonFact } from './client-values.ts';
import { PERSON_FACT_SELECTION, toPersonFact } from './person-fact-read.ts';

const PAGE_SIZE = 200;
const MAX_PERSON_FACTS = 1600;

// The default token acts as the member who asked; answerClientValues refuses before this when there is none.
// #1256 (stretch): the same read for a company's facts, by its own relation
const listFactsAsCaller = (subject: 'personId' | 'companyId'): ClientValuesDependencies['listPersonFactsAsCaller'] => async (recordId) => {
  try {
    const caller = new CoreApiClient();
    const facts: PersonFact[] = [];
    let after: string | undefined;
    for (;;) {
      const { extractedFacts } = await caller.query({
        extractedFacts: {
          __args: {
            // filter: { personId: { eq: personId } },
            filter: { [subject]: { eq: recordId } },
            orderBy: [{ id: 'AscNullsLast' }],
            first: PAGE_SIZE,
            ...(after !== undefined ? { after } : {}),
          },
          pageInfo: { hasNextPage: true, endCursor: true },
          edges: { node: PERSON_FACT_SELECTION },
        },
      });
      const edges: { node?: Record<string, unknown> }[] = extractedFacts?.edges ?? [];
      for (const edge of edges) {
        const fact = toPersonFact(edge.node);
        if (fact !== undefined) facts.push(fact);
      }
      const endCursor = extractedFacts?.pageInfo?.endCursor;
      if (extractedFacts?.pageInfo?.hasNextPage !== true || typeof endCursor !== 'string') return { facts, complete: true };
      if (facts.length >= MAX_PERSON_FACTS) return { facts, complete: false };
      after = endCursor;
    }
  } catch (error) {
    // A GraphQL error can quote the request, so only its kind is logged.
    console.warn(`client_values_read_refused ${error instanceof Error ? error.name : 'unknown'}`);
    return undefined;
  }
};

const listPersonFactsAsCaller = listFactsAsCaller('personId');
const listCompanyFactsAsCaller = listFactsAsCaller('companyId');

// #1256 (stretch): a company's name, read as the member
const companyNameAsCaller: NonNullable<ClientValuesDependencies['companyNameAsCaller']> = async (companyId) => {
  try {
    const caller = new CoreApiClient();
    const { companies } = await caller.query({
      companies: { __args: { filter: { id: { eq: companyId } }, first: 1 }, edges: { node: { id: true, name: true } } },
    });
    const node = (companies?.edges ?? [])[0]?.node as { id?: string; name?: string | null } | undefined;
    if (node?.id !== companyId) return undefined;
    const name = (node.name ?? '').trim();
    return name === '' ? undefined : name;
  } catch {
    return undefined;
  }
};

// #1256: the asked client's name, read as the member, so the chat says whose values it gives.
const clientNameAsCaller: NonNullable<ClientValuesDependencies['clientNameAsCaller']> = async (personId) => {
  try {
    const caller = new CoreApiClient();
    const { people } = await caller.query({
      people: {
        __args: { filter: { id: { eq: personId } }, first: 1 },
        edges: { node: { id: true, name: { firstName: true, lastName: true } } },
      },
    });
    const node = (people?.edges ?? [])[0]?.node as { id?: string; name?: { firstName?: string | null; lastName?: string | null } | null } | undefined;
    if (node?.id !== personId) return undefined;
    const name = `${node.name?.firstName ?? ''} ${node.name?.lastName ?? ''}`.trim();
    return name === '' ? undefined : name;
  } catch {
    return undefined;
  }
};

// export const clientValuesTool = (input: unknown, context?: unknown) =>
//   answerClientValues({
//     input,
//     context,
//     dependencies: { listPersonFactsAsCaller, sealKey: readReviewSealKey(process.env) },
//   });
export const clientValuesTool = (input: unknown, context?: unknown) =>
  answerClientValues({
    input,
    context,
    dependencies: { listPersonFactsAsCaller, clientNameAsCaller, listCompanyFactsAsCaller, companyNameAsCaller, sealKey: readReviewSealKey(process.env) },
  });
