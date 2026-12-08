// Text read as main's Python reads it, so a list ported from main loads to the same values.

// Python's str.strip() and str.split(): its whitespace, not JavaScript's
const PYTHON_SPACE = '\\t\\n\\x0b\\x0c\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
const EDGE_SPACE = new RegExp(`^[${PYTHON_SPACE}]+|[${PYTHON_SPACE}]+$`, 'g');
const SPACE_RUN = new RegExp(`[${PYTHON_SPACE}]+`);

export const pythonStrip = (text: string): string => text.replace(EDGE_SPACE, '');

export const pythonSplit = (text: string): string[] => pythonStrip(text).split(SPACE_RUN).filter((part) => part !== '');

// Python's csv reader in its default (excel) dialect: commas, double quotes, "" for a quote
export const parseCsv = (text: string): string[][] => {
  const records: string[][] = [];
  let record: string[] = [];
  let field = '';
  let quoted = false;
  let started = false;
  const endField = () => {
    record.push(field);
    field = '';
    started = false;
  };
  const endRecord = () => {
    endField();
    records.push(record);
    record = [];
  };
  for (let at = 0; at < text.length; at += 1) {
    const character = text[at];
    if (quoted) {
      if (character === '"' && text[at + 1] === '"') {
        field += '"';
        at += 1;
      } else if (character === '"') quoted = false;
      else field += character;
    } else if (character === '"' && !started) {
      quoted = true;
      started = true;
    } else if (character === ',') endField();
    else if (character === '\r' || character === '\n') {
      if (character === '\r' && text[at + 1] === '\n') at += 1;
      // a blank line is no record, as DictReader skips it
      if (started || record.length > 0) endRecord();
    } else {
      field += character;
      started = true;
    }
  }
  if (started || record.length > 0) endRecord();
  return records;
};

// csv.DictReader with every value stripped (main's `_rows`)
export const csvRows = (text: string): Record<string, string>[] => {
  const [header, ...records] = parseCsv(text);
  return records.map((record) => Object.fromEntries(header.map((name, index) => [name, pythonStrip(record[index] ?? '')])));
};
