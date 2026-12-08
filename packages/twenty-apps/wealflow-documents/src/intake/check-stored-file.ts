import { checkPictureSize } from './check-picture-size.ts';
import { type IntakeLimits } from './intake-limits.ts';
import { readImageSize } from './read-image-size.ts';
import {
  isProcessableFileKind,
  kindClaimedByName,
  sniffFileKind,
  type ProcessableFileKind,
} from './sniff-file-kind.ts';

// JPEG metadata can push the frame header well past the first kilobytes.
export const STORED_FILE_HEAD_BYTES = 256 * 1024;

export type RejectionReason =
  | 'no_file'
  | 'file_unreadable'
  | 'empty'
  | 'too_large'
  | 'too_many_at_once'
  | 'unsupported_type'
  | 'heic_not_supported'
  | 'type_mismatch'
  | 'image_size_unreadable'
  | 'image_too_large'
  | 'image_wrong_shape'
  | 'pdf_unreadable'
  | 'pdf_needs_password'
  | 'too_many_pages'
  | 'scanner_rejected';

export type StoredFileVerdict =
  | { accepted: true; kind: ProcessableFileKind }
  | { accepted: false; reason: RejectionReason; message: string };

export type StoredFileFacts = {
  fileName: string;
  // From the file store, never from the record or the client.
  sizeInBytes: number;
  head: Uint8Array;
  isOverUploadCap: boolean;
};

const KIND_LABELS: Record<ProcessableFileKind, string> = {
  pdf: 'PDF',
  jpeg: 'JPEG',
  png: 'PNG',
};

const formatMegabytes = (bytes: number): string =>
  `${Math.round((bytes / (1024 * 1024)) * 10) / 10} MB`;

export const reject = (reason: RejectionReason, message: string): StoredFileVerdict => ({
  accepted: false,
  reason,
  message,
});

// Cheapest first, as on WealFlow main. Never parses the file beyond an image header.
// The page count and the virus scan need the whole file, so mayProcess runs them after this.
export const checkStoredFile = (
  facts: StoredFileFacts,
  limits: IntakeLimits,
): StoredFileVerdict => {
  // Fails closed: NaN would pass both the size limit and the empty check below.
  if (!Number.isFinite(facts.sizeInBytes) || facts.sizeInBytes < 0) {
    return reject('file_unreadable', 'This file couldn’t be read. Upload it again.');
  }
  if (facts.sizeInBytes > limits.maxFileBytes) {
    return reject(
      'too_large',
      `This file is ${formatMegabytes(facts.sizeInBytes)}. The limit is ${formatMegabytes(limits.maxFileBytes)}.`,
    );
  }
  if (facts.sizeInBytes === 0 || facts.head.length === 0) {
    return reject('empty', 'This file is empty.');
  }
  if (facts.isOverUploadCap) {
    return reject(
      'too_many_at_once',
      `Too many files at once. Upload up to ${limits.maxFilesPerWindow} files every ${limits.filesWindowSeconds} seconds.`,
    );
  }
  const kind = sniffFileKind(facts.head);
  if (kind === 'heic') {
    // The bytes decide, not the name: a phone photo renamed .jpg is still HEIC (#515). No decoder
    // is in this app (a licence call for the owner), so the advisor is told how to get a JPEG.
    return reject(
      'heic_not_supported',
      'This is a HEIC photo, which can’t be read yet. Save or share it as a JPEG and upload it again.',
    );
  }
  if (!isProcessableFileKind(kind)) {
    return reject(
      'unsupported_type',
      'This type of file can’t be read. Upload a PDF, JPEG or PNG.',
    );
  }
  const claimedKind = kindClaimedByName(facts.fileName);
  if (claimedKind !== undefined && claimedKind !== kind) {
    return reject(
      'type_mismatch',
      `The file’s name says ${KIND_LABELS[claimedKind]}, but it is a ${KIND_LABELS[kind]}. Rename it or upload the right file.`,
    );
  }
  if (kind !== 'pdf') {
    const size = readImageSize(kind, facts.head);
    const problem =
      size === undefined
        ? 'unreadable'
        : checkPictureSize(size.width, size.height, limits.maxImagePixels);
    if (problem === 'unreadable' || size === undefined) {
      return reject(
        'image_size_unreadable',
        'This picture’s size can’t be read. Scan or photograph it again.',
      );
    }
    if (problem === 'too_large') {
      return reject(
        'image_too_large',
        `This picture is ${size.width} × ${size.height} pixels. The limit is ${Math.round(limits.maxImagePixels / 1_000_000)} megapixels.`,
      );
    }
    if (problem === 'wrong_shape') {
      return reject(
        'image_wrong_shape',
        `This picture is ${size.width} × ${size.height} pixels, too narrow or too wide to read. Crop it or scan it again.`,
      );
    }
  }
  return { accepted: true, kind };
};
