// CRA business number: 9 digits, optionally a 2-letter program and a 4-digit account (123456789RC0001).
// Checked before upper-casing, ASCII only: 'ﬀ' and 'ı' would otherwise upper-case into ASCII letters.
const BUSINESS_NUMBER = /^[0-9]{9}(?:[A-Za-z]{2}[0-9]{4})?$/;

// Empty becomes null so the unique index never sees two blank numbers.
export const normalizeBusinessNumber = (raw: unknown): { ok: true; value: string | null } | { ok: false } => {
  if (raw === null || raw === undefined) return { ok: true, value: null };
  if (typeof raw !== 'string') return { ok: false };
  const compact = raw.replace(/[\s-]/g, '');
  if (compact === '') return { ok: true, value: null };
  return BUSINESS_NUMBER.test(compact) ? { ok: true, value: compact.toUpperCase() } : { ok: false };
};
