// No imports here: the browser's pages and the extractors both read these.
// #1230: the sentences that only say a line is blank. The first two are BLANK_LINE_SENTENCE and
// PAGE_BLANK_HOLD, written out as the browser can't import the extractors; a test ties them.
export const FIELD_BLANK_SENTENCE = 'This field is blank on the uploaded form.';
export const PLAIN_BLANK_HOLDS: readonly string[] = ['This tax line is blank on the uploaded form.', 'This line is blank on the uploaded form.', FIELD_BLANK_SENTENCE];

// Any other reason on a blank asks a check, so the blank is a row to decide.
export const onlySaysBlank = (holdReason: string | null | undefined): boolean =>
  PLAIN_BLANK_HOLDS.reduce((rest, sentence) => rest.split(sentence).join(' '), holdReason ?? '').trim() === '';

// The same rule for a read the server filters: it can't split a reason, so it is given every one the
// extractors write for a plain blank (none, one sentence, or two run together)
export const PLAIN_BLANK_REASONS: readonly string[] = ['', ...PLAIN_BLANK_HOLDS, ...PLAIN_BLANK_HOLDS.flatMap((first) => PLAIN_BLANK_HOLDS.map((second) => `${first} ${second}`))];
