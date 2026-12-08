import { inflateSync } from 'node:zlib';
import DATA from './codes/t1-lines-compressed.json' with { type: 'json' };

// Keep the full CRA reference while avoiding repeated labels in the deployed bundle.
export const T1_CSV = inflateSync(Buffer.from(DATA.deflateBase64, 'base64')).toString('utf8');
