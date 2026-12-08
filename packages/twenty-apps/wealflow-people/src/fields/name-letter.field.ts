import {
  defineField,
  FieldType,
  STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS,
} from 'twenty-sdk/define';

import { NAME_LETTER_HASH } from 'src/name-letter';

export const NAME_LETTER_FIELD_UNIVERSAL_IDENTIFIER =
  'c677f001-4f3a-4c2d-8e1f-677000000010';

const NAME_LETTER_OPTION_UNIVERSAL_IDENTIFIERS = [
  'c677f101-4f3a-4c2d-8e1f-677000000001',
  'c677f101-4f3a-4c2d-8e1f-677000000002',
  'c677f101-4f3a-4c2d-8e1f-677000000003',
  'c677f101-4f3a-4c2d-8e1f-677000000004',
  'c677f101-4f3a-4c2d-8e1f-677000000005',
  'c677f101-4f3a-4c2d-8e1f-677000000006',
  'c677f101-4f3a-4c2d-8e1f-677000000007',
  'c677f101-4f3a-4c2d-8e1f-677000000008',
  'c677f101-4f3a-4c2d-8e1f-677000000009',
  'c677f101-4f3a-4c2d-8e1f-67700000000a',
  'c677f101-4f3a-4c2d-8e1f-67700000000b',
  'c677f101-4f3a-4c2d-8e1f-67700000000c',
  'c677f101-4f3a-4c2d-8e1f-67700000000d',
  'c677f101-4f3a-4c2d-8e1f-67700000000e',
  'c677f101-4f3a-4c2d-8e1f-67700000000f',
  'c677f101-4f3a-4c2d-8e1f-677000000010',
  'c677f101-4f3a-4c2d-8e1f-677000000011',
  'c677f101-4f3a-4c2d-8e1f-677000000012',
  'c677f101-4f3a-4c2d-8e1f-677000000013',
  'c677f101-4f3a-4c2d-8e1f-677000000014',
  'c677f101-4f3a-4c2d-8e1f-677000000015',
  'c677f101-4f3a-4c2d-8e1f-677000000016',
  'c677f101-4f3a-4c2d-8e1f-677000000017',
  'c677f101-4f3a-4c2d-8e1f-677000000018',
  'c677f101-4f3a-4c2d-8e1f-677000000019',
  'c677f101-4f3a-4c2d-8e1f-67700000001a',
  'c677f101-4f3a-4c2d-8e1f-67700000001b',
] as const;

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');

export const NAME_LETTER_OPTIONS = [
  ...LETTERS.map((letter, position) => ({
    id: NAME_LETTER_OPTION_UNIVERSAL_IDENTIFIERS[position],
    value: letter,
    label: letter,
    position,
    color: 'gray' as const,
  })),
  {
    id: NAME_LETTER_OPTION_UNIVERSAL_IDENTIFIERS[26],
    value: NAME_LETTER_HASH,
    label: '#',
    position: 26,
    color: 'gray' as const,
  },
];

export default defineField({
  universalIdentifier: NAME_LETTER_FIELD_UNIVERSAL_IDENTIFIER,
  objectUniversalIdentifier:
    STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS.person.universalIdentifier,
  type: FieldType.SELECT,
  name: 'nameLetter',
  label: 'Name letter',
  description:
    'First letter of the last name, or of the first name when there is no last name.',
  icon: 'IconAlphabetLatin',
  isNullable: false,
  // A string default must carry its own single quotes.
  defaultValue: `'${NAME_LETTER_HASH}'`,
  isUIEditable: false,
  options: NAME_LETTER_OPTIONS,
});
