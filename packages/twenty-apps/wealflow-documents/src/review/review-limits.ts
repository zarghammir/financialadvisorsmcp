// The route's cap on one request, in a file the screen can load too: the screen must know when
// Approve all would be refused, and review-decision.ts pulls in the server-only SIN guard.
export const MAX_FACTS_PER_REQUEST = 200;
// The most ids one bulk request may list. The listing stops at five pages of 200 facts, so a
// document's whole Approve all set always fits; the screen sends it in parts of the cap above.
export const MAX_SHOWN_IDS = 1000;
