/** Messages between `opfsClient.ts` (main thread) and `opfs.worker.ts`. */

/** Root directory in OPFS for received files: `incoming/<storageId>/<fileIndex>`. */
export const INCOMING_DIR = 'incoming';

export type OpfsRequest =
  | { id: number; op: 'probe' }
  | { id: number; op: 'open'; key: string }
  | { id: number; op: 'write'; key: string; offset: number; data: Uint8Array }
  | { id: number; op: 'close'; key: string }
  | { id: number; op: 'remove'; key: string }
  | { id: number; op: 'sweep'; maxAgeMs: number };

export type OpfsResponse =
  | { id: number; ok: true }
  | { id: number; ok: false; name: string; message: string };

/** Splits a `<storageId>/<fileIndex>` key into its directory and file names. */
export function splitKey(key: string): { dir: string; file: string } {
  const separator = key.indexOf('/');
  if (separator <= 0 || separator === key.length - 1 || key.indexOf('/', separator + 1) !== -1) {
    throw new TypeError(`Invalid OPFS key: ${key}`);
  }
  return { dir: key.slice(0, separator), file: key.slice(separator + 1) };
}
