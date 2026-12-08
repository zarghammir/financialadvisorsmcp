import { LABELS } from '../classify/labels.ts';
import SETTINGS_FILE from './category-settings.json' with { type: 'json' };

// The category a file sits under on a client's Files tab, and the words its title starts with. A
// category is a documentCategory record; a file with none is Uncategorised. One engine; every
// category, family and sorter label is an entry in category-settings.json.

export type DocumentCategorySetting = {
  key: string;
  id: string;
  name: string;
  position: number;
  sorterCategories: readonly string[];
};

export type DocumentFamilySetting = { family: string; title: string | null; category: string | null };

export type CategorySettings = {
  categories: readonly DocumentCategorySetting[];
  families: readonly DocumentFamilySetting[];
  sorterLabels: Readonly<Record<string, string>>;
};

// Values of extractedDocument.documentFamily (objects/extracted-document.object.ts, which a test
// holds to this list). The settings are checked against it when loaded (CR-1 P3-1 on #1076).
export const DOCUMENT_FAMILY_VALUES = ['T1', 'TAX_FORM', 'T2', 'NOA', 'CRA_ACCOUNT_STATEMENT', 'CORPORATE_FINANCIALS', 'UNKNOWN'] as const;

export type DocumentFamilyValue = (typeof DOCUMENT_FAMILY_VALUES)[number];

const isFamilyValue = (value: unknown): value is DocumentFamilyValue =>
  typeof value === 'string' && (DOCUMENT_FAMILY_VALUES as readonly string[]).includes(value);

export type DocumentToFile = { documentFamily?: string | null; classifierLabel?: string | null; familyReason?: string | null };

// The sorter's label files and titles a document only when the sorter was sure the document is a kind
// we don't read. For UNSURE, MIXED and CHECKLIST the label is a guess: a guess would become a title and
// a category, and the copy's category is never written again once set (CR-2 on #1076).
export const LABEL_DECIDES_REASON = 'NOT_SUPPORTED';

const sureLabelOf = (document: DocumentToFile): string | null =>
  document.familyReason === LABEL_DECIDES_REASON && typeof document.classifierLabel === 'string' ? document.classifierLabel : null;

const KEY = /^[A-Z][A-Z0-9_]*$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const filledText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';

const once = (values: readonly string[], what: string) => {
  const seen = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) throw new Error(`category settings: ${what} ${value} is listed twice`);
    seen.add(value);
  }
};

// A typo here would file documents under Uncategorised with no error, so the file is checked when loaded.
export const readCategorySettings = (file: unknown): CategorySettings => {
  if (!isRecord(file) || !Array.isArray(file.categories) || !Array.isArray(file.families) || !isRecord(file.sorterLabels)) {
    throw new Error('category settings: needs categories, families and sorterLabels');
  }
  const sorterCategories = new Set(LABELS.map((label) => label.category));
  const categories = file.categories.map((raw, position): DocumentCategorySetting => {
    const where = `category settings, category ${position + 1}`;
    if (!isRecord(raw) || typeof raw.key !== 'string' || !KEY.test(raw.key)) throw new Error(`${where}: key is UPPER_SNAKE`);
    if (typeof raw.id !== 'string' || !UUID.test(raw.id)) throw new Error(`${where}: id is a fixed uuid`);
    if (!filledText(raw.name) || /uncategori[sz]ed/i.test(raw.name)) throw new Error(`${where}: needs a name; Uncategorised is no category`);
    if (!Array.isArray(raw.sorterCategories) || !raw.sorterCategories.every((name) => sorterCategories.has(name) && name !== 'unknown')) {
      throw new Error(`${where}: sorterCategories are the sorter's categories in classify/labels.ts`);
    }
    return { key: raw.key, id: raw.id, name: raw.name.trim(), position, sorterCategories: Object.freeze([...raw.sorterCategories]) };
  });
  once(categories.map(({ key }) => key), 'key');
  once(categories.map(({ id }) => id), 'id');
  once(categories.map(({ name }) => name.toLowerCase()), 'name');
  once(categories.flatMap((category) => category.sorterCategories), 'sorter category');
  const keys = new Set(categories.map(({ key }) => key));

  const families = file.families.map((raw, index): DocumentFamilySetting => {
    const where = `category settings, family ${index + 1}`;
    if (!isRecord(raw) || !filledText(raw.family)) throw new Error(`${where}: needs family`);
    if (!isFamilyValue(raw.family)) throw new Error(`${where}: ${raw.family} is not a document family`);
    if (raw.title !== null && !filledText(raw.title)) throw new Error(`${where}: title is words or null`);
    if (raw.category !== null && !(typeof raw.category === 'string' && keys.has(raw.category))) {
      throw new Error(`${where}: category is a category key or null`);
    }
    return { family: raw.family, title: raw.title === null ? null : raw.title.trim(), category: raw.category };
  });
  once(families.map(({ family }) => family), 'family');
  const unlisted = DOCUMENT_FAMILY_VALUES.filter((value) => !families.some(({ family }) => family === value));
  if (unlisted.length > 0) throw new Error(`category settings: every document family is listed (missing ${unlisted.join(', ')})`);

  const labelled = LABELS.filter((label) => label.category !== 'unknown').map((label) => label.id);
  const titled = Object.keys(file.sorterLabels);
  const missing = labelled.filter((id) => !titled.includes(id));
  const extra = titled.filter((id) => !labelled.includes(id));
  if (missing.length > 0 || extra.length > 0) {
    throw new Error(`category settings: sorterLabels names every sorter label once (missing ${missing.join(', ')}; not a label ${extra.join(', ')})`);
  }
  const sorterLabels: Record<string, string> = {};
  for (const [id, title] of Object.entries(file.sorterLabels)) {
    if (!filledText(title)) throw new Error(`category settings: sorter label ${id} needs title words`);
    sorterLabels[id] = title.trim();
  }

  return Object.freeze({
    categories: Object.freeze(categories.map((category) => Object.freeze(category))),
    families: Object.freeze(families.map((family) => Object.freeze(family))),
    sorterLabels: Object.freeze(sorterLabels),
  });
};

export const CATEGORY_SETTINGS = readCategorySettings(SETTINGS_FILE);

export const DOCUMENT_CATEGORIES = CATEGORY_SETTINGS.categories;

export const DOCUMENT_FAMILIES: readonly string[] = Object.freeze(CATEGORY_SETTINGS.families.map(({ family }) => family));

const own = <TValue>(record: Readonly<Record<string, TValue>>, key: unknown): key is string =>
  typeof key === 'string' && Object.prototype.hasOwnProperty.call(record, key);

const familySettingOf = (settings: CategorySettings, family: unknown): DocumentFamilySetting | undefined =>
  typeof family === 'string' ? settings.families.find((entry) => entry.family === family) : undefined;

// Only a family that names a category or a title decides; UNKNOWN (or none) leaves it to the sorter.
const decidingFamily = (settings: CategorySettings, family: unknown) => {
  const entry = familySettingOf(settings, family);
  return entry !== undefined && (entry.category !== null || entry.title !== null) ? entry : undefined;
};

const sorterCategoryOf = (label: unknown): string | null => {
  if (typeof label !== 'string') return null;
  return LABELS.find((entry) => entry.id === label)?.category ?? null;
};

export type DocumentCategoryDecision = { category: DocumentCategorySetting; by: 'family' | 'label' };

// The category a document is filed under and what decided it, or null for Uncategorised.
export const documentCategoryDecisionFor = (
  document: DocumentToFile,
  settings: CategorySettings = CATEGORY_SETTINGS,
): DocumentCategoryDecision | null => {
  const family = decidingFamily(settings, document.documentFamily);
  if (family !== undefined) {
    const category = family.category === null ? undefined : settings.categories.find(({ key }) => key === family.category);
    return category === undefined ? null : { category, by: 'family' };
  }
  const sorterCategory = sorterCategoryOf(sureLabelOf(document));
  if (sorterCategory === null) return null;
  const category = settings.categories.find((entry) => entry.sorterCategories.includes(sorterCategory));
  return category === undefined ? null : { category, by: 'label' };
};

export const documentCategoryFor = (document: DocumentToFile, settings: CategorySettings = CATEGORY_SETTINGS): DocumentCategorySetting | null =>
  documentCategoryDecisionFor(document, settings)?.category ?? null;

// The words a document's title starts with ("T1", "Notice of assessment"); its year follows them.
export const documentTitleWords = (document: DocumentToFile, settings: CategorySettings = CATEGORY_SETTINGS): string | null => {
  const family = decidingFamily(settings, document.documentFamily);
  if (family !== undefined) return family.title;
  const label = sureLabelOf(document);
  return own(settings.sorterLabels, label) ? settings.sorterLabels[label] : null;
};
