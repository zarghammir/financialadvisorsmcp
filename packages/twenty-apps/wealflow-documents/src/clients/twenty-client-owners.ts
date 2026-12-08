import { CoreApiClient } from 'twenty-client-sdk/core';
import { type RoutePayload } from 'twenty-sdk/define';

import { type DirectoryPerson, OWNER_FIELDS } from '../company/org-tree-model.ts';
import { type ClientOwnersDependencies, handleClientOwnersRequest } from './client-owners-request.ts';
import { type CompanyFact, type OwnedCompany } from './client-companies.ts';
import { PAGE_INFO, type Page, paging, type Read, readAll } from './read-all.ts';

type Query = (request: unknown) => Promise<Record<string, unknown>>;

export const OWNER_FACT_SELECTION = {
  id: true,
  companyId: true,
  fieldName: true,
  extractedValue: true,
  editedValue: true,
  status: true,
  holdReason: true,
  partyIndex: true,
  extractedDocumentId: true,
  pageNumber: true,
  boxX: true,
  boxY: true,
  boxWidth: true,
  boxHeight: true,
} as const;

export const ownerFactsFilter = (companyId: string | null) => ({
  and: [companyId === null ? { companyId: { is: 'NOT_NULL' } } : { companyId: { eq: companyId } }, { fieldName: { in: OWNER_FIELDS } }],
});

type PersonNode = { id: string; name?: { firstName?: string | null; lastName?: string | null } | null };
type CompanyNode = { id: string; name?: string | null };

// A GraphQL error can quote the request, so only its kind is logged.
const guarded = async <TNode>(label: string, read: () => Promise<Read<TNode>>): Promise<Read<TNode> | undefined> => {
  try {
    return await read();
  } catch (error) {
    console.warn(`client_owners_read_refused ${label} ${error instanceof Error ? error.name : 'unknown'}`);
    return undefined;
  }
};

export const clientOwnersReadsWith = (query: Query): ClientOwnersDependencies => ({
  readOwnerFacts: (companyId) =>
    guarded('facts', () =>
      readAll<CompanyFact>(async (after) => {
        const result = await query({ extractedFacts: { __args: { ...paging(after), filter: ownerFactsFilter(companyId) }, pageInfo: PAGE_INFO, edges: { node: OWNER_FACT_SELECTION } } });
        return result.extractedFacts as Page<CompanyFact> | undefined;
      }),
    ),
  readPeople: () =>
    guarded('people', async () => {
      const read = await readAll<PersonNode>(async (after) => {
        const result = await query({ people: { __args: paging(after), pageInfo: PAGE_INFO, edges: { node: { id: true, name: { firstName: true, lastName: true } } } } });
        return result.people as Page<PersonNode> | undefined;
      });
      const nodes = read.nodes.map((node): DirectoryPerson => ({ id: node.id, firstName: node.name?.firstName ?? '', lastName: node.name?.lastName ?? '' }));
      return { nodes, complete: read.complete };
    }),
  readCompanies: () =>
    guarded('companies', async () => {
      const read = await readAll<CompanyNode>(async (after) => {
        const result = await query({ companies: { __args: paging(after), pageInfo: PAGE_INFO, edges: { node: { id: true, name: true } } } });
        return result.companies as Page<CompanyNode> | undefined;
      });
      return { nodes: read.nodes.map((node): OwnedCompany => ({ id: node.id, name: node.name ?? '' })), complete: read.complete };
    }),
});

// The actor comes only from Twenty's execution context; in a route the default token acts as that member.
export const clientOwnersRoute = (event: RoutePayload, context?: { workspaceMemberId?: string | null }) => {
  const caller = new CoreApiClient();
  return handleClientOwnersRequest({
    body: event.body,
    actorId: context?.workspaceMemberId ?? null,
    dependencies: clientOwnersReadsWith(async (request) => (await caller.query(request as never)) as Record<string, unknown>),
  });
};
