import { normalizeBusinessNumber } from './business-number.ts';
import { compareOrgNames, ORG_NAME_RESULTS } from './company-name.ts';

export type CompanyCandidate = { id: string; name: string | null; businessNumber: string | null };

export type T2Identity = { name?: string; businessNumber?: string };

export const MATCH_LABELS = {
  SAME_BUSINESS_NUMBER: 'same_business_number',
  SAME_NAME: 'same_name',
  SIMILAR_NAME: 'similar_name',
} as const;

export type MatchLabel = (typeof MATCH_LABELS)[keyof typeof MATCH_LABELS];

// No business number or root in here: the card names the company and says why it matched (R149).
export type CompanyMatch = {
  companyId: string;
  companyName: string;
  label: MatchLabel;
  nameDiffers: boolean;
  businessNumberDiffers: boolean;
};

export const MAX_SHOWN_MATCHES = 3;

const RANK: Record<MatchLabel, number> = {
  [MATCH_LABELS.SAME_BUSINESS_NUMBER]: 0,
  [MATCH_LABELS.SAME_NAME]: 1,
  [MATCH_LABELS.SIMILAR_NAME]: 2,
};

// One company, many program accounts (RC, RT, RP…): only the nine-digit root says who it is.
export const businessNumberRoot = (raw: unknown): string | undefined => {
  const normalized = normalizeBusinessNumber(raw);
  return normalized.ok && normalized.value !== null ? normalized.value.slice(0, 9) : undefined;
};

const matchOf = (t2: T2Identity, t2Root: string | undefined, candidate: CompanyCandidate): CompanyMatch | undefined => {
  const candidateRoot = businessNumberRoot(candidate.businessNumber);
  const name = compareOrgNames(t2.name ?? '', candidate.name ?? '');
  const bothNumbered = t2Root !== undefined && candidateRoot !== undefined;
  const shown = (label: MatchLabel): CompanyMatch => ({
    companyId: candidate.id,
    companyName: candidate.name ?? '',
    label,
    nameDiffers: name === ORG_NAME_RESULTS.DIFFERS,
    businessNumberDiffers: bothNumbered && t2Root !== candidateRoot,
  });
  if (bothNumbered && t2Root === candidateRoot) return shown(MATCH_LABELS.SAME_BUSINESS_NUMBER);
  if (name === ORG_NAME_RESULTS.FULL) return shown(MATCH_LABELS.SAME_NAME);
  if (name === ORG_NAME_RESULTS.FUZZY) return shown(MATCH_LABELS.SIMILAR_NAME);
  return undefined;
};

// Ordered for the card; nothing here is ever picked for the advisor (R148).
export const findCompanyMatches = (
  t2: T2Identity,
  companies: readonly CompanyCandidate[],
): { shown: CompanyMatch[]; moreCount: number } => {
  const t2Root = businessNumberRoot(t2.businessNumber);
  const found = companies
    .map((candidate) => matchOf(t2, t2Root, candidate))
    .filter((match): match is CompanyMatch => match !== undefined)
    .sort(
      (first, second) =>
        RANK[first.label] - RANK[second.label] ||
        (first.companyName < second.companyName ? -1 : first.companyName > second.companyName ? 1 : 0) ||
        (first.companyId < second.companyId ? -1 : 1),
    );
  return { shown: found.slice(0, MAX_SHOWN_MATCHES), moreCount: Math.max(0, found.length - MAX_SHOWN_MATCHES) };
};
