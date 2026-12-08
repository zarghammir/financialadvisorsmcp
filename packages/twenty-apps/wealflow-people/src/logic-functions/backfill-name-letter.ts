import { CoreApiClient } from 'twenty-client-sdk/core';
import {
  definePostInstallLogicFunction,
  type InstallPayload,
} from 'twenty-sdk/define';

import {
  BACKFILL_BUDGET_MS,
  collectMismatchedIdsByLetter,
  deadlineIn,
  type PersonNameLetterRecord,
  withRateLimitRetry,
  writeNameLetters,
} from 'src/write-name-letters';

const PAGE_SIZE = 200;

type PeoplePage = {
  edges?: { node?: PersonNameLetterRecord | null }[] | null;
  pageInfo?: {
    hasNextPage?: boolean | null;
    endCursor?: string | null;
  } | null;
};

const readPeoplePage = async (
  client: CoreApiClient,
  after: string | undefined,
  deadline: number,
): Promise<PeoplePage> => {
  const result = await withRateLimitRetry(
    () =>
      client.query({
        people: {
          __args: {
            first: PAGE_SIZE,
            after,
            orderBy: [{ createdAt: 'AscNullsFirst' }, { id: 'AscNullsFirst' }],
          },
          edges: {
            node: {
              id: true,
              name: { firstName: true, lastName: true },
              nameLetter: true,
            },
          },
          pageInfo: { hasNextPage: true, endCursor: true },
        },
      } as Parameters<CoreApiClient['query']>[0]),
    deadline,
  );

  return (result as { people?: PeoplePage | null }).people ?? {};
};

// Reads a page at a time, so memory holds ids and not whole records, then writes one bulk
// update per letter. Fresh installs and later upgrades both run it; a matching letter is left alone.
const handler = async (_payload: InstallPayload): Promise<void> => {
  // The budget starts when the run does, before any client work.
  const deadline = deadlineIn(BACKFILL_BUDGET_MS);
  const client = new CoreApiClient();
  const idsByLetter = new Map<string, string[]>();
  let after: string | undefined;

  do {
    const page = await readPeoplePage(client, after, deadline);
    const people = (page.edges ?? []).flatMap((edge) =>
      edge.node ? [edge.node] : [],
    );

    for (const [letter, ids] of collectMismatchedIdsByLetter(people)) {
      const bucket = idsByLetter.get(letter);

      if (bucket) {
        bucket.push(...ids);
      } else {
        idsByLetter.set(letter, ids);
      }
    }

    after = page.pageInfo?.hasNextPage
      ? (page.pageInfo.endCursor ?? undefined)
      : undefined;
  } while (after);

  await writeNameLetters(client, idsByLetter, deadline);
};

export default definePostInstallLogicFunction({
  universalIdentifier: 'c6770000-0000-4000-8000-000000000304',
  name: 'backfill-name-letter',
  description:
    'Pages through people after install or upgrade and writes a name letter that does not match the name.',
  timeoutSeconds: 900,
  shouldRunOnVersionUpgrade: true,
  handler,
});
