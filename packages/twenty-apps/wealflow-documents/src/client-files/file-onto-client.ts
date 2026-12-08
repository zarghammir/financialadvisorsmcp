import { DOCUMENT_CATEGORIES, documentCategoryDecisionFor, type DocumentCategorySetting } from '../categories/document-category.ts';
import { errorClass } from '../pages/store-pages.ts';
import { clientFileId } from './client-file-id.ts';
import { clientFileNameFor } from './client-file-name.ts';

// #676: a document on a client gets a copy of its original upload on that client's Files tab, in
// the category category-settings.json gives it, named by the document's title once it has one.
// The category comes only from documentCategoryDecisionFor, so a new family or category needs no change here. The copy follows the document's link (product ruling on #1061). Never
// writes the document: a failure leaves the link as it is.

export type FixedCategory = DocumentCategorySetting;

export type ClientFileDocument = {
  id: string;
  documentFamily: string | null;
  classifierLabel: string | null;
  familyReason: string | null;
  personId: string | null;
  companyId: string | null;
  // the document's title (#1076), null until one is written
  title: string | null;
  // the document's stored files; only exactly one is copied
  files: { url: string; label: string }[];
};

export type ClientFileTarget = { targetPersonId: string | null; targetCompanyId: string | null };

// categoryFromLabel: the category the app set from a sorter label, while the copy still has it.
// name and label are the copy's own and its file's, the one the Files tab shows; a rename there
// writes both. nameFromApp: the name the app last gave it, null on a copy made before it was kept.
export type ExistingClientFile = ClientFileTarget & {
  categoryId: string | null;
  categoryFromLabel: string | null;
  deleted: boolean;
  name: string | null;
  label: string | null;
  storedFileId: string | null;
  nameFromApp: string | null;
};

export type ClientFileRename = { from: string; to: string; storedFileId: string };

export type NewClientFile = ClientFileTarget & { id: string; name: string; fileId: string; categoryId: string | null; categoryFromLabel: string | null };

export type FileOntoClientDependencies = {
  loadDocument: (documentId: string) => Promise<ClientFileDocument | undefined>;
  // soft-deleted ones too, so a copy a person deleted is never filed again
  findClientFile: (fileId: string) => Promise<ExistingClientFile | undefined>;
  // The id of the category record to file under: the fixed one, or one already in the workspace by the
  // same name, never a second of that name; made here if neither stands. null when it was deleted.
  ensureCategory: (category: FixedCategory) => Promise<string | null>;
  // writes the category only where the file has none, with categoryFromLabel; true when it wrote
  setCategoryIfEmpty: (fileId: string, categoryId: string, categoryFromLabel: string | null) => Promise<boolean>;
  // CR-1 P3-2 on #1076: moves a copy from the category its label gave to its family's, only while
  // it still has the label's and is not deleted; clears categoryFromLabel. true when it wrote
  refileByFamily: (fileId: string, fromCategoryId: string, toCategoryId: string) => Promise<boolean>;
  // points the app's own copy at the target, only while it is not deleted; true when it wrote
  retargetClientFile: (fileId: string, target: ClientFileTarget) => Promise<boolean>;
  // clears a deleted copy's targets and leaves it deleted, so a restore puts it on no client
  clearDeletedClientFile: (fileId: string) => Promise<boolean>;
  // gives the app's own copy a new name, only while it still has the app's name and is not deleted;
  // true when it wrote
  renameClientFile: (fileId: string, rename: ClientFileRename) => Promise<boolean>;
  readOriginal: (url: string) => Promise<Uint8Array>;
  uploadOriginal: (bytes: Uint8Array, fileName: string) => Promise<{ fileId: string }>;
  createClientFile: (file: NewClientFile) => Promise<void>;
};

export const FILE_ONTO_CLIENT_TRIGGER_FIELD_NAMES = ['person', 'personId', 'company', 'companyId', 'documentFamily', 'classifierLabel', 'familyReason', 'title'] as const;

// renamed: this run gave the app's own copy the document's current name. renameFailed: the rename
// threw; the run still moved, unfiled or filed the copy, and the next run tries the rename again
export type FileOntoClientOutcome = (
  | { outcome: 'filed'; fileId: string; categoryId: string | null }
  | { outcome: 'category_set' | 'refiled'; fileId: string; categoryId: string }
  | { outcome: 'kept' | 'deleted_by_hand' | 'moved_client' | 'unfiled'; fileId: string }
  | { outcome: 'not_found' | 'no_client' | 'two_clients' | 'no_file' | 'link_unsettled' }
  | { outcome: 'failed'; step: FailedStep }
) & { renamed?: true; renameFailed?: true };

export type FailedStep = 'load' | 'find' | 'category' | 'read' | 'upload' | 'create' | 'move' | 'clear' | 'rename';

// A decision is made again when the link or the copy changed under it; this bounds the runs.
const MAX_DECISIONS = 3;

const DECIDE_AGAIN = Symbol('decide again');

const EVENT = 'file_onto_client';

class StepFailure extends Error {
  readonly step: FailedStep;
  readonly causeClass: string;

  constructor(step: FailedStep, cause: unknown) {
    super(step);
    this.step = step;
    this.causeClass = errorClass(cause);
  }
}

const step = async <TResult>(name: FailedStep, call: () => Promise<TResult>): Promise<TResult> => {
  try {
    return await call();
  } catch (error) {
    throw new StepFailure(name, error);
  }
};

// Codes only: no name, no file name, no record id.
const logged = (outcome: FileOntoClientOutcome, detail = ''): FileOntoClientOutcome => {
  console.log(`${EVENT} ${outcome.outcome}${detail === '' ? '' : ` ${detail}`}`);
  return outcome;
};

const categoryWord = (categoryId: string | null): string =>
  categoryId === null ? 'none' : (DOCUMENT_CATEGORIES.find(({ id }) => id === categoryId)?.key.toLowerCase() ?? 'other');

const isBlank = (value: string | null | undefined): boolean => value === null || value === undefined || value === '';

type CategoryChoice = { categoryId: string; by: 'family' | 'label' };

const categoryChoiceFor = async (document: ClientFileDocument, dependencies: FileOntoClientDependencies): Promise<CategoryChoice | null> => {
  const decision = documentCategoryDecisionFor(document);
  if (decision === null) return null;
  const categoryId = await step('category', () => dependencies.ensureCategory(decision.category));
  return categoryId === null ? null : { categoryId, by: decision.by };
};

const fromLabelOf = (choice: CategoryChoice | null): string | null => (choice?.by === 'label' ? choice.categoryId : null);

const sameTarget = (file: ClientFileTarget, target: ClientFileTarget): boolean =>
  (file.targetPersonId ?? null) === target.targetPersonId && (file.targetCompanyId ?? null) === target.targetCompanyId;

const NO_TARGET: ClientFileTarget = { targetPersonId: null, targetCompanyId: null };

const hasTarget = (file: ClientFileTarget): boolean => !isBlank(file.targetPersonId) || !isBlank(file.targetCompanyId);

// undefined for no client, null for two
const singleTargetOf = (document: ClientFileDocument): ClientFileTarget | null | undefined => {
  const person = !isBlank(document.personId);
  const company = !isBlank(document.companyId);
  if (!person && !company) return undefined;
  if (person && company) return null;
  return { targetPersonId: person ? document.personId : null, targetCompanyId: company ? document.companyId : null };
};

// After every write the link is read again: when a later run moved the document meanwhile, the
// decision is made again, so whichever run writes last leaves the copy on the document's client.
const linkStillOn = async (documentId: string, wrote: ClientFileTarget | null | undefined, dependencies: FileOntoClientDependencies): Promise<boolean> => {
  const now = await step('load', () => dependencies.loadDocument(documentId));
  const link = now === undefined ? undefined : singleTargetOf(now);
  if (wrote === undefined || wrote === null) return link === wrote;
  return link !== undefined && link !== null && sameTarget(link, wrote);
};

// Only a name the app gave gives way: a copy a person renamed keeps its name for good.
const renameIfTheAppsName = async (document: ClientFileDocument, fileId: string, existing: ExistingClientFile, dependencies: FileOntoClientDependencies): Promise<boolean> => {
  const { storedFileId } = existing;
  if (document.files.length !== 1 || storedFileId === null) return false;
  const [original] = document.files;
  const appsName = existing.nameFromApp ?? clientFileNameFor(null, original.label);
  if (existing.name !== appsName || existing.label !== appsName) return false;
  const to = clientFileNameFor(document.title, original.label);
  if (to === appsName) return false;
  return step('rename', () => dependencies.renameClientFile(fileId, { from: appsName, to, storedFileId }));
};

// renameFailed: the error class of this run's last failed rename, null once one went through
type Run = { renamed: boolean; renameFailed: string | null };

// A rename that keeps failing must never keep a moved or unlinked document's copy on the old client.
const renameWithoutStopping = async (document: ClientFileDocument, fileId: string, existing: ExistingClientFile, dependencies: FileOntoClientDependencies, run: Run): Promise<void> => {
  try {
    if (await renameIfTheAppsName(document, fileId, existing, dependencies)) Object.assign(run, { renamed: true, renameFailed: null });
  } catch (error) {
    if (!(error instanceof StepFailure)) throw error;
    run.renameFailed = error.causeClass;
  }
};

const decideOnce = async (documentId: string, dependencies: FileOntoClientDependencies, run: Run): Promise<FileOntoClientOutcome | typeof DECIDE_AGAIN> => {
  const document = await step('load', () => dependencies.loadDocument(documentId));
  if (document === undefined) return { outcome: 'not_found' };
  const target = singleTargetOf(document);
  const fileId = clientFileId(document.id);

  const existing = await step('find', () => dependencies.findClientFile(fileId));
  if (existing?.deleted === true) {
    // stays deleted; off the old client too, so a restore there can't bring it back on the wrong client
    if (hasTarget(existing) && (target === undefined || target === null || !sameTarget(existing, target))) {
      await step('clear', () => dependencies.clearDeletedClientFile(fileId));
    }
    return { outcome: 'deleted_by_hand', fileId };
  }
  if (existing !== undefined) await renameWithoutStopping(document, fileId, existing, dependencies, run);
  // #1072: a document on two clients belongs to neither, so its copy comes off as on an unlink
  if (target === undefined || target === null) {
    if (existing === undefined || !hasTarget(existing)) return { outcome: target === null ? 'two_clients' : 'no_client' };
    const cleared = await step('move', () => dependencies.retargetClientFile(fileId, NO_TARGET));
    return cleared && (await linkStillOn(documentId, target, dependencies)) ? { outcome: 'unfiled', fileId } : DECIDE_AGAIN;
  }
  if (existing !== undefined) {
    if (!sameTarget(existing, target)) {
      const moved = await step('move', () => dependencies.retargetClientFile(fileId, target));
      return moved && (await linkStillOn(documentId, target, dependencies)) ? { outcome: 'moved_client', fileId } : DECIDE_AGAIN;
    }
    if (existing.categoryId !== null) {
      // a category a person or a family set is never changed; one a label set gives way to a family
      if (existing.categoryFromLabel !== existing.categoryId) return { outcome: 'kept', fileId };
      if (documentCategoryDecisionFor(document)?.by !== 'family') return { outcome: 'kept', fileId };
      const choice = await categoryChoiceFor(document, dependencies);
      if (choice === null || choice.categoryId === existing.categoryId) return { outcome: 'kept', fileId };
      const fromCategoryId = existing.categoryId;
      const refiled = await step('category', () => dependencies.refileByFamily(fileId, fromCategoryId, choice.categoryId));
      return refiled ? { outcome: 'refiled', fileId, categoryId: choice.categoryId } : { outcome: 'kept', fileId };
    }
    const choice = await categoryChoiceFor(document, dependencies);
    if (choice === null) return { outcome: 'kept', fileId };
    const written = await step('category', () => dependencies.setCategoryIfEmpty(fileId, choice.categoryId, fromLabelOf(choice)));
    return written ? { outcome: 'category_set', fileId, categoryId: choice.categoryId } : { outcome: 'kept', fileId };
  }

  if (document.files.length !== 1) return { outcome: 'no_file' };
  const [original] = document.files;
  const choice = await categoryChoiceFor(document, dependencies);
  const categoryId = choice?.categoryId ?? null;
  const bytes = await step('read', () => dependencies.readOriginal(original.url));
  // no upload once a copy stands or the link moved: an unused upload is a stray copy of the original
  if ((await step('find', () => dependencies.findClientFile(fileId))) !== undefined) return DECIDE_AGAIN;
  if (!(await linkStillOn(documentId, target, dependencies))) return DECIDE_AGAIN;
  // a name stored before the SIN screen on file names (#1064) is screened here too
  const name = clientFileNameFor(document.title, original.label);
  const uploaded = await step('upload', () => dependencies.uploadOriginal(bytes, name));
  if (!(await linkStillOn(documentId, target, dependencies))) return DECIDE_AGAIN;
  try {
    await dependencies.createClientFile({ id: fileId, name, fileId: uploaded.fileId, categoryId, categoryFromLabel: fromLabelOf(choice), ...target });
  } catch (error) {
    // A clash on this id means another run filed it, maybe on another client: decide again from it.
    const filedMeanwhile = await dependencies.findClientFile(fileId).catch(() => undefined);
    if (filedMeanwhile !== undefined) return DECIDE_AGAIN;
    throw new StepFailure('create', error);
  }
  return (await linkStillOn(documentId, target, dependencies)) ? { outcome: 'filed', fileId, categoryId } : DECIDE_AGAIN;
};

const decideAndFile = async (documentId: string, dependencies: FileOntoClientDependencies, run: Run): Promise<FileOntoClientOutcome> => {
  for (let decision = 0; decision < MAX_DECISIONS; decision += 1) {
    const outcome = await decideOnce(documentId, dependencies, run);
    if (outcome !== DECIDE_AGAIN) return outcome;
  }
  return { outcome: 'link_unsettled' };
};

const withRename = (outcome: FileOntoClientOutcome, run: Run): FileOntoClientOutcome => ({
  ...outcome,
  ...(run.renamed ? { renamed: true as const } : {}),
  ...(run.renameFailed !== null ? { renameFailed: true as const } : {}),
});

const detailOf = (outcome: FileOntoClientOutcome, detail: string, run: Run): string =>
  [detail, outcome.renamed === true ? 'renamed' : '', run.renameFailed !== null ? `rename_failed ${run.renameFailed}` : ''].filter((part) => part !== '').join(' ');

export const fileOntoClient = async (documentId: string, dependencies: FileOntoClientDependencies): Promise<FileOntoClientOutcome> => {
  const run: Run = { renamed: false, renameFailed: null };
  try {
    const outcome = withRename(await decideAndFile(documentId, dependencies, run), run);
    return logged(outcome, detailOf(outcome, 'categoryId' in outcome ? `category:${categoryWord(outcome.categoryId)}` : '', run));
  } catch (error) {
    if (error instanceof StepFailure) {
      const failed = withRename({ outcome: 'failed', step: error.step }, run);
      return logged(failed, detailOf(failed, `${error.step} ${error.causeClass}`, run));
    }
    const unknown = withRename({ outcome: 'failed', step: 'load' }, run);
    return logged(unknown, detailOf(unknown, `unknown ${errorClass(error)}`, run));
  }
};
