export const NAME_LETTER_HASH = 'HASH';

export type PersonNameParts = {
  firstName?: string | null;
  lastName?: string | null;
};

// NFD plus combining marks, so Émond and Emond share E.
const COMBINING_MARK = /\p{M}/gu;

// Letters that do not decompose under NFD, mapped to the letter a reader files them under.
const LETTER_WITHOUT_DECOMPOSITION: Record<string, string> = {
  Ł: 'L',
  Ø: 'O',
  Đ: 'D',
  Ð: 'D',
  Æ: 'A',
  Œ: 'O',
  // Uppercasing ß gives SS, but a capital sharp S stays as it is.
  ẞ: 'S',
};

export const letterForPersonName = (
  name: PersonNameParts | null | undefined,
): string => {
  const lastName = name?.lastName?.trim() ?? '';
  const firstName = name?.firstName?.trim() ?? '';
  const source = lastName.length > 0 ? lastName : firstName;

  if (source.length === 0) {
    return NAME_LETTER_HASH;
  }

  const folded = source.normalize('NFD').replace(COMBINING_MARK, '');
  // Uppercasing can expand a letter (ß becomes SS), so take the first letter of the result.
  const firstLetter = (folded[0] ?? '').toUpperCase()[0] ?? '';
  const letter = LETTER_WITHOUT_DECOMPOSITION[firstLetter] ?? firstLetter;

  return /^[A-Z]$/.test(letter) ? letter : NAME_LETTER_HASH;
};
