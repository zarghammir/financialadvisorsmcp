import { type RoutePayload } from 'twenty-sdk/define';

import { handleReviewRequest } from './handle-review-request.ts';
import { readReviewSealKey } from './review-seal.ts';
import { createTwentyReviewDependencies } from './twenty-review-dependencies.ts';

export { REVIEW_FACT_ROUTE_PATH } from './review-fact-route-path.ts';

// The actor comes only from Twenty's execution context, never from the request body.
export const reviewFactRoute = (
  event: RoutePayload,
  context?: { workspaceMemberId?: string | null },
) =>
  handleReviewRequest({
    body: event.body,
    actorId: context?.workspaceMemberId ?? null,
    sealKey: readReviewSealKey(process.env),
    now: new Date(),
    dependencies: createTwentyReviewDependencies(),
  });
