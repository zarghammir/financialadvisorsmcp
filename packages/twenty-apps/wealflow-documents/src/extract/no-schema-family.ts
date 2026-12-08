import { DOCUMENT_FAMILIES } from '../categories/document-category.ts';
import { EXTRACTABLE_FAMILIES } from './schema-pack.ts';

// A family a person can pick that has no schema in the pack yet (#643 item 1). Such a document
// would wait PROCESSING with its pages read for good: no values run takes it, and no sweep did.
// It is failed instead, with a sentence that says it is kept (PM, #643). The code stays in the log.
export const NO_SCHEMA_FAMILIES: readonly string[] = Object.freeze(
  DOCUMENT_FAMILIES.filter((family) => family !== 'UNKNOWN' && !EXTRACTABLE_FAMILIES.includes(family)),
);

export const NO_SCHEMA_SENTENCE = 'We can’t read this kind of document yet. It’s saved. Check its values by hand.';
export const NO_SCHEMA_OUTCOME = 'no_schema_family';

// Twenty reads an emptied text back as '' or null
const UNCLAIMED = { or: [{ extractionRunId: { is: 'NULL' } }, { extractionRunId: { eq: '' } }] };

// Pages read, a family with no schema, and no values run: the one shape this fails. A person who
// picks a family with a schema before the write sends the document out of the filter.
export const noSchemaFilter = () => [
  { status: { eq: 'PROCESSING' } },
  { pagesReadAt: { is: 'NOT_NULL' } },
  { documentFamily: { in: [...NO_SCHEMA_FAMILIES] } },
  UNCLAIMED,
];

type EventRecord = { status?: string | null; pagesReadAt?: string | null; documentFamily?: string | null };

// The cheap check on the event: the write itself checks again.
export const hasNoSchemaFamily = (after: EventRecord): boolean =>
  after.status === 'PROCESSING' &&
  typeof after.pagesReadAt === 'string' &&
  after.pagesReadAt !== '' &&
  NO_SCHEMA_FAMILIES.includes(after.documentFamily ?? '');
