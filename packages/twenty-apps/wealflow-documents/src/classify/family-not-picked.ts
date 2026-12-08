// No family picked yet: UNKNOWN, or never set (Twenty reads a select never set as null). The sort
// claims only such a document, and a person's reset to UNKNOWN matches the same way (ruling 145).
export const FAMILY_NOT_PICKED = { or: [{ documentFamily: { in: ['UNKNOWN'] } }, { documentFamily: { is: 'NULL' } }] };
