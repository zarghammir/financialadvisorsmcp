export type FileHead = { head: Uint8Array; sizeInBytes: number | undefined };

const totalFromContentRange = (contentRange: string | null): number | undefined => {
  const match = contentRange?.match(/^bytes \d+-\d+\/(\d+)$/);
  return match ? Number(match[1]) : undefined;
};

// Reads at most maxBytes even if the server ignores the Range header, then cancels the rest,
// so a huge or bomb-like file never lands in memory. The size comes from the server's headers.
export const readBoundedHead = async (
  response: Response,
  maxBytes: number,
): Promise<FileHead> => {
  const sizeInBytes =
    response.status === 206
      ? totalFromContentRange(response.headers.get('content-range'))
      : response.headers.has('content-length')
        ? Number(response.headers.get('content-length'))
        : undefined;
  const head = new Uint8Array(maxBytes);
  let filled = 0;
  const reader = response.body?.getReader();
  if (reader === undefined) {
    return { head: head.subarray(0, 0), sizeInBytes };
  }
  try {
    while (filled < maxBytes) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      const take = Math.min(value.length, maxBytes - filled);
      head.set(value.subarray(0, take), filled);
      filled += take;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return { head: head.subarray(0, filled), sizeInBytes };
};
