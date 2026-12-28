import { describe, it, expect } from 'vitest';
import { CHUNK_HEADER_BYTES, decodeChunk, encodeChunk } from '../src/services/chunkHeader';

describe('Chunk header (FE-HDR)', () => {
  it('FE-HDR-01: round-trips the file index, the offset and the payload', () => {
    const payload = new Uint8Array([1, 2, 3, 4]).buffer;
    const encoded = encodeChunk(3, 1024, payload);

    expect(encoded.byteLength).toBe(CHUNK_HEADER_BYTES + 4);
    const decoded = decodeChunk(encoded);
    expect(decoded?.fileIndex).toBe(3);
    expect(decoded?.offset).toBe(1024);
    expect([...(decoded?.payload ?? [])]).toEqual([1, 2, 3, 4]);
  });

  it('FE-HDR-02: carries offsets above 4 GiB', () => {
    const offset = 5_000_000_000;
    const decoded = decodeChunk(encodeChunk(1, offset, new ArrayBuffer(0)));
    expect(decoded?.fileIndex).toBe(1);
    expect(decoded?.offset).toBe(offset);
    expect(decoded?.payload.byteLength).toBe(0);
  });

  it('FE-HDR-03: rejects a message shorter than the header', () => {
    expect(decodeChunk(new ArrayBuffer(CHUNK_HEADER_BYTES - 1))).toBeNull();
  });
});
