import {
  checkStoredFile,
  reject,
  STORED_FILE_HEAD_BYTES,
  type StoredFileVerdict,
} from './check-stored-file.ts';
import { type IntakeLimits } from './intake-limits.ts';
import { type FileHead } from './read-bounded-head.ts';
import { isOverUploadCap, type CreatedDocument } from './upload-cap.ts';
import { type VirusScanner } from './virus-scan.ts';

export type CreatorFields = { creatorMemberId: string | null; createdAt: string };

export type DocumentForIntake = CreatedDocument &
  CreatorFields & { name: string; files: { fileId: string; url: string }[] };

// Who sent the create, from the create event, and the server's clock when it was checked.
// A client can set a record's createdBy and createdAt, so only these say who and when (#514).
export type CreationFacts = { senderMemberId: string | null; checkedAt: string };

export type MayProcessDependencies = {
  limits: IntakeLimits;
  loadDocument: (documentId: string) => Promise<DocumentForIntake | undefined>;
  // Every document the member (or, for null, anyone without one) created in the window, deleted ones included.
  listUploaderDocuments: (creatorMemberId: string | null, sinceIso: string, untilIso: string) => Promise<CreatedDocument[]>;
  correctCreation: (documentId: string, corrected: CreatorFields) => Promise<void>;
  readFileHead: (url: string, maxBytes: number) => Promise<FileHead>;
  countPdfPages: (pdfBytes: Uint8Array) => Promise<number>;
  scanFile: VirusScanner;
};

const UNREADABLE_PDF = reject('pdf_unreadable', 'This PDF can’t be opened. It may be damaged.');

// pdf.js throws PasswordException (code 1 needs one, 2 the one given is wrong) for a locked PDF.
// Nothing here ever holds a password, so both mean the same thing to the advisor (#515).
const NEEDS_PASSWORD_PDF = reject(
  'pdf_needs_password',
  'This PDF needs a password to open. Remove the password and upload it again.',
);

const isPasswordError = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'PasswordException';

const CLOCK_SKEW_MS = 5_000;

// A createdAt set back by less than one window can at most double one person's cap.
const recordMatchesCreation = (document: DocumentForIntake, creation: CreationFacts, limits: IntakeLimits) => {
  const createdAt = Date.parse(document.createdAt);
  const checkedAt = Date.parse(creation.checkedAt);
  return (
    document.creatorMemberId === creation.senderMemberId &&
    createdAt <= checkedAt + CLOCK_SKEW_MS &&
    createdAt > checkedAt - limits.filesWindowSeconds * 1000
  );
};

const checkPageCount = async (
  url: string,
  fileHead: FileHead & { sizeInBytes: number },
  dependencies: MayProcessDependencies,
): Promise<StoredFileVerdict | undefined> => {
  let wholeFile = fileHead.head;
  if (wholeFile.length < fileHead.sizeInBytes) {
    try {
      wholeFile = (await dependencies.readFileHead(url, fileHead.sizeInBytes)).head;
    } catch {
      return reject('file_unreadable', 'This file couldn’t be read. Upload it again.');
    }
  }
  // A shorter read means the stored file changed under us; judge nothing from half a file.
  if (wholeFile.length !== fileHead.sizeInBytes) {
    return reject('file_unreadable', 'This file couldn’t be read. Upload it again.');
  }
  let pageCount: number;
  try {
    pageCount = await dependencies.countPdfPages(wholeFile);
  } catch (error) {
    return isPasswordError(error) ? NEEDS_PASSWORD_PDF : UNREADABLE_PDF;
  }
  if (!Number.isSafeInteger(pageCount) || pageCount < 1) {
    return UNREADABLE_PDF;
  }
  if (pageCount > dependencies.limits.maxPdfPages) {
    return reject(
      'too_many_pages',
      `This PDF has ${pageCount} pages. The limit is ${dependencies.limits.maxPdfPages}.`,
    );
  }
  return undefined;
};

// The one gate a processing job must pass. It re-runs every check on the stored file each time
// and trusts no stored verdict or status: any workspace user can obtain the app's token (#514).
// The create trigger passes `creation`; later checks have only the stored record to go on.
export const mayProcess = async (
  documentId: string,
  dependencies: MayProcessDependencies,
  creation?: CreationFacts,
): Promise<StoredFileVerdict> => {
  let document = await dependencies.loadDocument(documentId);
  // A refusal would be undone by the next check, so the record itself is made true (CR-1 B1).
  if (document !== undefined && creation !== undefined && !recordMatchesCreation(document, creation, dependencies.limits)) {
    const corrected = { creatorMemberId: creation.senderMemberId, createdAt: creation.checkedAt };
    await dependencies.correctCreation(document.id, corrected);
    document = { ...document, ...corrected };
  }
  if (document === undefined || document.files.length !== 1) {
    return reject('no_file', 'This document has no file. Upload one file.');
  }
  const [file] = document.files;
  let fileHead: FileHead;
  try {
    fileHead = await dependencies.readFileHead(file.url, STORED_FILE_HEAD_BYTES);
  } catch {
    return reject('file_unreadable', 'This file couldn’t be read. Upload it again.');
  }
  if (fileHead.sizeInBytes === undefined || !Number.isSafeInteger(fileHead.sizeInBytes)) {
    return reject('file_unreadable', 'This file couldn’t be read. Upload it again.');
  }
  const windowStart = new Date(
    Date.parse(document.createdAt) - dependencies.limits.filesWindowSeconds * 1000,
  ).toISOString();
  const uploaderDocuments = await dependencies.listUploaderDocuments(
    document.creatorMemberId,
    windowStart,
    document.createdAt,
  );
  const verdict = checkStoredFile(
    {
      fileName: document.name,
      sizeInBytes: fileHead.sizeInBytes,
      head: fileHead.head,
      isOverUploadCap: isOverUploadCap(document, uploaderDocuments, dependencies.limits),
    },
    dependencies.limits,
  );
  if (!verdict.accepted) {
    return verdict;
  }
  if (verdict.kind === 'pdf') {
    const pageVerdict = await checkPageCount(
      file.url,
      { head: fileHead.head, sizeInBytes: fileHead.sizeInBytes },
      dependencies,
    );
    if (pageVerdict !== undefined) {
      return pageVerdict;
    }
  }
  const scanResult = await dependencies.scanFile({ documentId: document.id, fileId: file.fileId });
  if (scanResult === 'infected') {
    return reject('scanner_rejected', 'The virus scan flagged this file.');
  }
  return verdict;
};
