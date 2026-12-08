// Corporate clients on the Clients page: one card a company, beside the family cards.
export type ClientCompany = { id: string; name: string };

export type CompanyCard = { key: string; companyId: string; title: string; toCheck: number };

const UNNAMED_COMPANY = 'Unnamed company';

const wordsOf = (typed: string): string[] => typed.toLowerCase().split(/\s+/).filter((word) => word !== '');

export const buildCompanyCards = ({ companies, toCheckByCompany }: { companies: readonly ClientCompany[]; toCheckByCompany: Record<string, number> }): CompanyCard[] =>
  companies
    .map((company) => ({ key: `company:${company.id}`, companyId: company.id, title: company.name.trim() || UNNAMED_COMPANY, toCheck: toCheckByCompany[company.id] ?? 0 }))
    .sort((left, right) => left.title.localeCompare(right.title));

// Every typed word must be in the company's name, as for a person on a family card.
export const searchCompanyCards = (cards: readonly CompanyCard[], typed: string): CompanyCard[] => {
  const words = wordsOf(typed);
  return words.length === 0 ? [...cards] : cards.filter((card) => words.every((word) => card.title.toLowerCase().includes(word)));
};

export const companyCardsToCheck = (cards: readonly CompanyCard[]): CompanyCard[] => cards.filter((card) => card.toCheck > 0);

export const companiesWords = (count: number): string => `${count} ${count === 1 ? 'company' : 'companies'}`;
