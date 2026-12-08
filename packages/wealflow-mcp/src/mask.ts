// Groups of 3 digits split by spaces, dots, slashes or any dash kind. Over-masking is the safe side.
const SIN_RUN = /(?<!\d)\d{3}(?:[\s.\/\-\u2010-\u2015\u2212]{0,3}\d{3}){2}(?!\d)/g;
const SIN_MASK = '***-***-***';

export const maskSin = (text: string): string => {
  return text.replace(SIN_RUN, SIN_MASK);
};

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
};

export const maskDeep = (value: unknown): unknown => {
  if (typeof value === 'string') return maskSin(value);
  if (Array.isArray(value)) return value.map((item) => maskDeep(item));
  if (isPlainObject(value)) {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      result[maskSin(key)] = maskDeep(item);
    }
    return result;
  }
  return value;
};
