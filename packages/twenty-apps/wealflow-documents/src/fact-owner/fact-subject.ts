// Whose a fact is. PARTY is a numbered party on a form, such as a Schedule 50 shareholder.
export const FACT_SUBJECTS = {
  HOLDER: 'HOLDER',
  SPOUSE: 'SPOUSE',
  DEPENDANT: 'DEPENDANT',
  COMPANY: 'COMPANY',
  PARTY: 'PARTY',
} as const;

export type FactSubject = (typeof FACT_SUBJECTS)[keyof typeof FACT_SUBJECTS];

export const isFactSubject = (value: unknown): value is FactSubject =>
  (Object.values(FACT_SUBJECTS) as unknown[]).includes(value);
