// Markup between digits hides a SIN from the rule: "046 454<br>286", "046&nbsp;454",
// "<td>046</td><td>454</td>". Every SIN check that reads markup reads it through plainText.

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  nbsp: ' ', ensp: ' ', emsp: ' ', thinsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
  ndash: '-', mdash: '-', minus: '-', hyphen: '-', shy: ' ', zwj: ' ', zwnj: ' ', lrm: ' ', rlm: ' ',
};
// soft hyphen, zero-width space/joiners, direction marks, word joiner, BOM: decoded to nothing they
// would glue a digit onto a SIN ("1&shy;046 454 286"), so each becomes a space (CR-2 N1 on #564)
const INVISIBLE = /[\u00ad\u200b-\u200f\u2060\ufeff]/g;
const ENTITY = /&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z][a-z0-9]{1,31});?/gi;
const LINE_BREAK_TAG = /<br\s*\/?>/gi;
const TAG = /<\/?[a-z][^<>]*>/gi;
// each pass undoes one layer of encoding; a deeper one is not left to hide a SIN (#572)
const MAX_PASSES = 8;

const decodeEntity = (match: string, name: string): string => {
  if (name.startsWith('#')) {
    const codePoint = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return codePoint > 0 && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : ' ';
  }
  const known = NAMED_ENTITIES[name.toLowerCase()];
  if (known !== undefined) return known;
  // an unknown entity between two digit groups would hide them from the rule: a space, fail closed
  if (match.endsWith(';')) return ' ';
  // with no ';' a browser reads the longest known name and leaves the rest: "&nbsp454" (#572)
  for (let length = name.length - 1; length >= 2; length -= 1) {
    const prefix = NAMED_ENTITIES[name.slice(0, length).toLowerCase()];
    if (prefix !== undefined) return `${prefix}${name.slice(length)}`;
  }
  return match;
};

const decodeOnce = (text: string): string =>
  text.replace(LINE_BREAK_TAG, '\n').replace(TAG, ' ').replace(ENTITY, decodeEntity);

// an entity under any number of "amp;" layers, read whole in one pass (#754)
const DEEP_ENTITY = /&(?:amp;)*(?:#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z][a-z0-9]{1,31});?/gi;

// Until nothing changes, for markup written as entities ("&amp;amp;nbsp;"); past the bound, every
// entity left, however deep, becomes a space.
export const plainText = (text: string): string => {
  let plain = text;
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    const next = decodeOnce(plain);
    if (next === plain) return plain.replace(INVISIBLE, ' ');
    plain = next;
  }
  return decodeOnce(plain).replace(DEEP_ENTITY, ' ').replace(INVISIBLE, ' ');
};
