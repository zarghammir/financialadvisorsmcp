import { deflateRawSync } from 'node:zlib';

const bytes = (...values: number[]): Uint8Array => Uint8Array.from(values);

const concat = (...parts: Uint8Array[]): Uint8Array => {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
  }
  return joined;
};

const uint32 = (value: number): Uint8Array =>
  bytes((value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff);

const uint16 = (value: number): Uint8Array => bytes((value >>> 8) & 0xff, value & 0xff);

export const makePng = (width: number, height: number): Uint8Array =>
  concat(
    bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
    uint32(13),
    new TextEncoder().encode('IHDR'),
    uint32(width),
    uint32(height),
    bytes(8, 2, 0, 0, 0),
    uint32(0),
  );

const MAX_SEGMENT_DATA_BYTES = 65_533;

// Metadata is split into APP segments because a segment's 16-bit length caps it at 64 KB.
const makeMetadataSegments = (metadataBytes: number): Uint8Array[] => {
  const segments: Uint8Array[] = [];
  for (let left = metadataBytes; left > 0; left -= MAX_SEGMENT_DATA_BYTES) {
    const dataBytes = Math.min(left, MAX_SEGMENT_DATA_BYTES);
    segments.push(concat(bytes(0xff, 0xe1), uint16(dataBytes + 2), new Uint8Array(dataBytes)));
  }
  return segments;
};

// A JPEG whose frame header sits after the given bytes of metadata, like phone EXIF.
export const makeJpeg = (width: number, height: number, metadataBytes = 16): Uint8Array =>
  concat(
    bytes(0xff, 0xd8),
    ...makeMetadataSegments(metadataBytes),
    bytes(0xff, 0xc0),
    uint16(17),
    bytes(8),
    uint16(height),
    uint16(width),
    bytes(3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1),
    bytes(0xff, 0xda),
  );

// A well-formed PDF with blank pages and a correct cross-reference table.
export const makePdf = (pageCount = 1): Uint8Array => {
  const pageIds = Array.from({ length: pageCount }, (_, index) => index + 3);
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageCount} >>`,
    ...pageIds.map(() => '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>'),
  ];
  let text = '%PDF-1.7\n';
  const offsets = objects.map((body, index) => {
    const offset = text.length;
    text += `${index + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const crossReferenceOffset = text.length;
  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  text += offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  text += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${crossReferenceOffset}\n%%EOF\n`;
  return new TextEncoder().encode(text);
};

// A one-page PDF that needs a password to open (made with reportlab's standard encryption; its
// user password is "open-sesame" and nothing else in it is real). pdf.js throws PasswordException.
export const makeLockedPdf = (): Uint8Array => Uint8Array.from(Buffer.from('JVBERi0xLjMKJZOMi54gUmVwb3J0TGFiIEdlbmVyYXRlZCBQREYgZG9jdW1lbnQgKG9wZW5zb3VyY2UpCjEgMCBvYmoKPDwKL0YxIDIgMCBSCj4+CmVuZG9iagoyIDAgb2JqCjw8Ci9CYXNlRm9udCAvSGVsdmV0aWNhIC9FbmNvZGluZyAvV2luQW5zaUVuY29kaW5nIC9OYW1lIC9GMSAvU3VidHlwZSAvVHlwZTEgL1R5cGUgL0ZvbnQKPj4KZW5kb2JqCjMgMCBvYmoKPDwKL0NvbnRlbnRzIDggMCBSIC9NZWRpYUJveCBbIDAgMCA1OTUuMjc1NiA4NDEuODg5OCBdIC9QYXJlbnQgNyAwIFIgL1Jlc291cmNlcyA8PAovRm9udCAxIDAgUiAvUHJvY1NldCBbIC9QREYgL1RleHQgL0ltYWdlQiAvSW1hZ2VDIC9JbWFnZUkgXQo+PiAvUm90YXRlIDAgL1RyYW5zIDw8Cgo+PiAKICAvVHlwZSAvUGFnZQo+PgplbmRvYmoKNCAwIG9iago8PAovUGFnZU1vZGUgL1VzZU5vbmUgL1BhZ2VzIDcgMCBSIC9UeXBlIC9DYXRhbG9nCj4+CmVuZG9iago1IDAgb2JqCjw8Ci9BdXRob3IgKCpcMzAxL1wzNzJcMDMyXDMzMlwyNjE2XDI0MSkgL0NyZWF0aW9uRGF0ZSAoXDAxN1wyMjVyXDI0NFNcMjA3XDM1NnJcMzQyXDIwMlwzMzZcMzAxVC9IdVwwMjNcMjIyXDM1MVwzMjJcMzcxMzspIC9DcmVhdG9yICgqXDMwMS9cMzcyXDAzMlwzMzJcMjYxNlwyNDEpIC9LZXl3b3JkcyAoKSAvTW9kRGF0ZSAoXDAxN1wyMjVyXDI0NFNcMjA3XDM1NnJcMzQyXDIwMlwzMzZcMzAxVC9IdVwwMjNcMjIyXDM1MVwzMjJcMzcxMzspIC9Qcm9kdWNlciAoXDAzMVwzMTIwXDM3M1wwMjFcMzAzXDIyMiJcMjYwXDIyM1wyNzZcMjY1Ij80LFpcMzIwXDI3MFwyMDdcMjYwIzEjIFwyMjBBXDI2M1wwMDNcMjYzXFxcMzQ3LlwyNzdcMzU1QykgCiAgL1N1YmplY3QgKD5cMzAxM1wzNDRcMDA2XDMyNFwyNjclXDI3M1wzMjZcMjEyKSAvVGl0bGUgKD5cMzAxNFwzNzVcMDI3XDMzM1wyNzMnKSAvVHJhcHBlZCAvRmFsc2UKPj4KZW5kb2JqCjYgMCBvYmoKPDwKL0ZpbHRlciAvU3RhbmRhcmQgL08gPDE4REEzRjg2Q0U1NDAxMTZCQTA0QTUwRDI5Qzc5NDQ3Qjg4RkY2RThEOEI2Q0IzNEVBNTZGQzUyQjg2RUI0RTM+IC9QIC00IC9SIDIgL1UgPDkyODhBRTNFNDNBQTQyODM3QzUyQTRFMEE5RjZGOUFBNjVGMjU3M0I2OEFGNDUxMDNGNzEzRTdCRDQyRjBCMEM+IC9WIDEKPj4KZW5kb2JqCjcgMCBvYmoKPDwKL0NvdW50IDEgL0tpZHMgWyAzIDAgUiBdIC9UeXBlIC9QYWdlcwo+PgplbmRvYmoKOCAwIG9iago8PAovRmlsdGVyIFsgL0FTQ0lJODVEZWNvZGUgL0ZsYXRlRGVjb2RlIF0gL0xlbmd0aCAxMTQKPj4Kc3RyZWFtCvxIDzmYXUpShVOQH0/dtSlC/v+FJ4fHMaNSwifQdQRRTsQswKEArTDNFzr7P32lqlhuJgvhuFEvoCRWyv0RcGDM/mHnEA//wF6vrHJxsruEy8MOdT47kDhR7KQ/jKd+BZP7Z9ivO+YYODGxUUS+QV0WnGVuZHN0cmVhbQplbmRvYmoKeHJlZgowIDkKMDAwMDAwMDAwMCA2NTUzNSBmIAowMDAwMDAwMDYxIDAwMDAwIG4gCjAwMDAwMDAwOTIgMDAwMDAgbiAKMDAwMDAwMDE5OSAwMDAwMCBuIAowMDAwMDAwNDAyIDAwMDAwIG4gCjAwMDAwMDA0NzAgMDAwMDAgbiAKMDAwMDAwMDk1MiAwMDAwMCBuIAowMDAwMDAxMTQ3IDAwMDAwIG4gCjAwMDAwMDEyMDYgMDAwMDAgbiAKdHJhaWxlcgo8PAovRW5jcnlwdCA2IDAgUgovSUQgCls8MWMxNzgxOThmYmRmYTUxYjI1OTk1ZDg5ZDQxMDIwNDM+PDFjMTc4MTk4ZmJkZmE1MWIyNTk5NWQ4OWQ0MTAyMDQzPl0KJSBSZXBvcnRMYWIgZ2VuZXJhdGVkIFBERiBkb2N1bWVudCAtLSBkaWdlc3QgKG9wZW5zb3VyY2UpCgovSW5mbyA1IDAgUgovUm9vdCA0IDAgUgovU2l6ZSA5Cj4+CnN0YXJ0eHJlZgoxNDEwCiUlRU9GCg==', 'base64'));

// The start of an ISO base media file: a size, "ftyp", the major brand, a minor version and the
// compatible brands. A phone's HEIC photo opens with brand "heic" and lists "mif1" (#515).
export const makeIsoMediaHead = (majorBrand: string, compatibleBrands: string[] = ['mif1', 'heic']): Uint8Array => {
  const ascii = (text: string) => Array.from(text, (character) => character.charCodeAt(0));
  const body = [...ascii('ftyp'), ...ascii(majorBrand), 0, 0, 0, 0, ...compatibleBrands.flatMap(ascii)];
  const size = body.length + 4;
  return Uint8Array.from([0, 0, 0, size, ...body, ...new Array(64).fill(0)]);
};

// A Windows program (MZ header and PE offset), as a renamed .exe would carry.
export const makeWindowsExecutable = (): Uint8Array => {
  const program = new Uint8Array(512);
  program.set([0x4d, 0x5a], 0);
  program.set([0x80, 0, 0, 0], 0x3c);
  program.set([0x50, 0x45, 0, 0], 0x80);
  return program;
};

// One entry that inflates to `inflatedBytes` zeros: the classic zip bomb shape.
export const makeZipBomb = (inflatedBytes: number): Uint8Array => {
  const compressed = new Uint8Array(deflateRawSync(new Uint8Array(inflatedBytes), { level: 9 }));
  const name = new TextEncoder().encode('zeros.bin');
  const littleEndian32 = (value: number): number[] => [
    value & 0xff,
    (value >>> 8) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 24) & 0xff,
  ];
  return concat(
    bytes(0x50, 0x4b, 0x03, 0x04, 20, 0, 0, 0, 8, 0, 0, 0, 0, 0, 0, 0, 0, 0),
    Uint8Array.from(littleEndian32(compressed.length)),
    Uint8Array.from(littleEndian32(inflatedBytes)),
    bytes(name.length, 0, 0, 0),
    name,
    compressed,
  );
};

// A response that would stream `totalBytes` and counts how many bytes were pulled from it.
export const makeCountingResponse = (
  totalBytes: number,
  { status = 200, chunkBytes = 64 * 1024, headers = {} as Record<string, string> } = {},
): { response: Response; pulledBytes: () => number } => {
  let pulled = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull: (controller) => {
      if (pulled >= totalBytes) {
        controller.close();
        return;
      }
      const size = Math.min(chunkBytes, totalBytes - pulled);
      pulled += size;
      controller.enqueue(new Uint8Array(size));
    },
  });
  return {
    response: new Response(stream, { status, headers }),
    pulledBytes: () => pulled,
  };
};
