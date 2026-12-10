// #1345: a name that ends in a full stop ("Chen Holdings Inc.") at the end of a sentence takes one full stop, never
// "Inc..". Only a pair right after a letter is joined; an ellipsis ("...") stays as it is.
export const oneFullStop = (text: string): string => text.replace(/(?<=\p{L})\.\.(?!\.)/gu, '.');
