export type ImageSize = { width: number; height: number };

const readUint16 = (bytes: Uint8Array, offset: number): number =>
  (bytes[offset] << 8) | bytes[offset + 1];

const readUint32 = (bytes: Uint8Array, offset: number): number =>
  ((bytes[offset] << 24) >>> 0) +
  (bytes[offset + 1] << 16) +
  (bytes[offset + 2] << 8) +
  bytes[offset + 3];

const IHDR = [0x49, 0x48, 0x44, 0x52];

const readPngSize = (head: Uint8Array): ImageSize | undefined => {
  if (head.length < 24 || !IHDR.every((byte, index) => head[12 + index] === byte)) {
    return undefined;
  }
  return { width: readUint32(head, 16), height: readUint32(head, 20) };
};

const isStartOfFrame = (marker: number): boolean =>
  marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;

const isStandaloneMarker = (marker: number): boolean =>
  marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8);

// Walks the segment headers up to the first frame header; never decodes image data.
const readJpegSize = (head: Uint8Array): ImageSize | undefined => {
  let offset = 2;
  while (offset + 1 < head.length) {
    if (head[offset] !== 0xff) {
      return undefined;
    }
    while (offset < head.length && head[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= head.length) {
      return undefined;
    }
    const marker = head[offset];
    offset += 1;
    if (isStandaloneMarker(marker)) {
      continue;
    }
    if (marker === 0xd9 || marker === 0xda || offset + 2 > head.length) {
      return undefined;
    }
    const segmentLength = readUint16(head, offset);
    if (segmentLength < 2) {
      return undefined;
    }
    if (isStartOfFrame(marker)) {
      if (offset + 7 > head.length) {
        return undefined;
      }
      return { height: readUint16(head, offset + 3), width: readUint16(head, offset + 5) };
    }
    offset += segmentLength;
  }
  return undefined;
};

// Undefined when the size is not in the bytes read: the caller treats that as a rejection.
export const readImageSize = (
  kind: 'jpeg' | 'png',
  head: Uint8Array,
): ImageSize | undefined => (kind === 'png' ? readPngSize(head) : readJpegSize(head));
