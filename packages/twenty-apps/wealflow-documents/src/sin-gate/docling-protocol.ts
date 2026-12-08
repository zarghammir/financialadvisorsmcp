import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { ByteReader } from './reader-protocol.ts';
import { SinGateRefusedError } from './errors.ts';

export const DOCLING_SOCKET_VARIABLE = 'WEALFLOW_DOCLING_SOCKET';
export const MAX_DOCLING_BYTES = 8 * 1024 * 1024;
export class DoclingPendingError extends Error {
  readonly readyPages: number;
  readonly totalPages: number;
  constructor(readyPages: number, totalPages: number) { super('Local Docling pages are still being prepared'); this.name='DoclingPendingError';this.readyPages=readyPages;this.totalPages=totalPages; }
}
const frame = (bytes: Uint8Array) => { const header = Buffer.alloc(4); header.writeUInt32BE(bytes.length); return Buffer.concat([header, bytes]); };
type Connection = ConstructorParameters<typeof ByteReader>[0] & { write: (bytes: Uint8Array) => unknown };
export const exchangeDocling = async (socket: Connection, secret: Buffer, request: { header: Record<string, unknown>; payload?: Uint8Array }, timeoutMs = 10_000): Promise<Record<string, unknown>> => {
  if ((request.payload?.length ?? 0) > MAX_DOCLING_BYTES) throw new SinGateRefusedError('a local parser payload above its limit');
  const reader = new ByteReader(socket); const deadline = Date.now() + timeoutMs; const nonce = randomBytes(32);
  const mac = (suffix: string) => createHmac('sha256', secret).update(`wealflow-docling-v1${suffix}`).update(nonce).digest();
  socket.write(nonce);
  const proof = await reader.readExact(32, deadline);
  if (!timingSafeEqual(proof, mac(''))) throw new SinGateRefusedError('a local parser that did not prove its identity');
  socket.write(Buffer.concat([mac('client'), frame(Buffer.from(JSON.stringify(request.header))), frame(request.payload ?? new Uint8Array())]));
  const size = (await reader.readExact(4, deadline)).readUInt32BE();
  if (size > MAX_DOCLING_BYTES) throw new SinGateRefusedError('a local parser answer above its limit');
  const result: unknown = JSON.parse((await reader.readExact(size, deadline)).toString('utf8'));
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('docling_invalid_answer');
  return result as Record<string, unknown>;
};
