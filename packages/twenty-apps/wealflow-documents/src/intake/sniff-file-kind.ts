export type FileKind = 'pdf' | 'jpeg' | 'png' | 'heic' | 'zip' | 'executable' | 'unknown';

export type ProcessableFileKind = 'pdf' | 'jpeg' | 'png';

const startsWith = (head: Uint8Array, signature: readonly number[]): boolean =>
  head.length >= signature.length &&
  signature.every((byte, index) => head[index] === byte);

const PDF_SIGNATURE = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-
const JPEG_SIGNATURE = [0xff, 0xd8, 0xff];
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const ZIP_SIGNATURES = [
  [0x50, 0x4b, 0x03, 0x04],
  [0x50, 0x4b, 0x05, 0x06],
  [0x50, 0x4b, 0x07, 0x08],
];
const EXECUTABLE_SIGNATURES = [
  [0x4d, 0x5a], // Windows (MZ)
  [0x7f, 0x45, 0x4c, 0x46], // Linux (ELF)
  [0xfe, 0xed, 0xfa, 0xce], // Mach-O, 32-bit
  [0xfe, 0xed, 0xfa, 0xcf], // Mach-O, 64-bit
  [0xce, 0xfa, 0xed, 0xfe],
  [0xcf, 0xfa, 0xed, 0xfe],
  [0xca, 0xfe, 0xba, 0xbe], // Mach-O universal
];

// A phone's HEIC photo is an ISO base media file: a size, "ftyp", then a major brand (#515).
// These brands are HEIC and HEIF images. A video ("isom", "mp42") or an AVIF ("avif") is not.
const HEIC_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'hevm', 'hevs', 'mif1']);

const isHeic = (head: Uint8Array): boolean => {
  if (head.length < 12) {
    return false;
  }
  const text = (from: number): string => String.fromCharCode(...head.subarray(from, from + 4));
  return text(4) === 'ftyp' && HEIC_BRANDS.has(text(8));
};

// Only the bytes decide, never the name; as on WealFlow main, the signature must open the file.
export const sniffFileKind = (head: Uint8Array): FileKind => {
  if (startsWith(head, PDF_SIGNATURE)) {
    return 'pdf';
  }
  if (startsWith(head, JPEG_SIGNATURE)) {
    return 'jpeg';
  }
  if (startsWith(head, PNG_SIGNATURE)) {
    return 'png';
  }
  if (isHeic(head)) {
    return 'heic';
  }
  if (ZIP_SIGNATURES.some((signature) => startsWith(head, signature))) {
    return 'zip';
  }
  if (EXECUTABLE_SIGNATURES.some((signature) => startsWith(head, signature))) {
    return 'executable';
  }
  return 'unknown';
};

const KIND_BY_EXTENSION: Record<string, ProcessableFileKind> = {
  pdf: 'pdf',
  jpg: 'jpeg',
  jpeg: 'jpeg',
  png: 'png',
};

// What the file's name claims; undefined when the name makes no processable claim.
export const kindClaimedByName = (fileName: string): ProcessableFileKind | undefined => {
  const lastDot = fileName.lastIndexOf('.');
  if (lastDot < 0) {
    return undefined;
  }
  return KIND_BY_EXTENSION[fileName.slice(lastDot + 1).toLowerCase()];
};

export const isProcessableFileKind = (kind: FileKind): kind is ProcessableFileKind =>
  kind === 'pdf' || kind === 'jpeg' || kind === 'png';
