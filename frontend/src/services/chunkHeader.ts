/**
 * Binary chunk framing on the `p2p-data` channel: a fixed header followed by the payload.
 * Layout (big-endian): u32 file index within the offer, u64 byte offset within the file.
 */
export const CHUNK_HEADER_BYTES = 12;

export interface DecodedChunk {
  fileIndex: number;
  offset: number;
  payload: Uint8Array;
}

export function encodeChunk(fileIndex: number, offset: number, payload: ArrayBuffer): ArrayBuffer {
  const buffer = new ArrayBuffer(CHUNK_HEADER_BYTES + payload.byteLength);
  const view = new DataView(buffer);
  view.setUint32(0, fileIndex);
  view.setBigUint64(4, BigInt(offset));
  new Uint8Array(buffer, CHUNK_HEADER_BYTES).set(new Uint8Array(payload));
  return buffer;
}

/** Returns null when the message is too short to hold a header. */
export function decodeChunk(buffer: ArrayBuffer): DecodedChunk | null {
  if (buffer.byteLength < CHUNK_HEADER_BYTES) return null;
  const view = new DataView(buffer);
  return {
    fileIndex: view.getUint32(0),
    offset: Number(view.getBigUint64(4)),
    payload: new Uint8Array(buffer, CHUNK_HEADER_BYTES),
  };
}
