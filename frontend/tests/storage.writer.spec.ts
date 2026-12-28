import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FileMetadata } from '../src/types/transfer.types';
import { createFakeOpfs } from './mocks/opfs.mock';

const opfs = vi.hoisted(() => ({ fake: null as ReturnType<typeof createFakeOpfs> | null }));
vi.mock('../src/services/opfsClient', async () => {
  const { createFakeOpfs: create } = await import('./mocks/opfs.mock');
  opfs.fake = create();
  return { opfsClient: opfs.fake.client };
});

const { MemoryWriter, OpfsWriter, OPFS_IN_FLIGHT_HIGH_WATER_MARK } = await import('../src/services/storageWriter');

function fake() {
  if (!opfs.fake) throw new Error('OPFS fake not initialized');
  return opfs.fake;
}

describe('Storage Writers (FE-OPFS & FE-MEM)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    fake().reset();
  });

  describe('OpfsWriter', () => {
    it('FE-OPFS-01: writes each chunk at its offset and closes the file on complete', async () => {
      const writer = new OpfsWriter('store-1/0');
      await writer.ready;

      await writer.writeChunk(0, new Uint8Array([1, 2]));
      await writer.writeChunk(2, new Uint8Array([3, 4]));
      await writer.complete();

      const stored = fake().files.get('store-1/0');
      expect(stored?.open).toBe(false);
      expect([...(stored?.bytes ?? [])]).toEqual([1, 2, 3, 4]);
    });

    it('FE-OPFS-02: waits while more than 8 MB of writes are unconfirmed', async () => {
      let releaseDisk: () => void = () => {};
      fake().state.gate = new Promise<void>((resolve) => (releaseDisk = resolve));
      const writer = new OpfsWriter('store-2/0');
      const chunk = () => new Uint8Array(3 * 1024 * 1024);

      await writer.writeChunk(0, chunk());
      await writer.writeChunk(3 * 1024 * 1024, chunk());
      // 9 MB unconfirmed: above the mark, so this write waits for the disk.
      let thirdDone = false;
      const third = writer.writeChunk(6 * 1024 * 1024, chunk()).then(() => (thirdDone = true));
      await new Promise((r) => setTimeout(r, 10));
      expect(OPFS_IN_FLIGHT_HIGH_WATER_MARK).toBe(8 * 1024 * 1024);
      expect(thirdDone).toBe(false);

      releaseDisk();
      await third;
      await writer.complete();
      expect(fake().files.get('store-2/0')?.bytes.byteLength).toBe(9 * 1024 * 1024);
    });

    it('FE-OPFS-03: complete waits for pending writes before closing', async () => {
      let releaseDisk: () => void = () => {};
      fake().state.gate = new Promise<void>((resolve) => (releaseDisk = resolve));
      const writer = new OpfsWriter('store-3/0');
      await writer.writeChunk(0, new Uint8Array(10));

      const completing = writer.complete();
      await new Promise((r) => setTimeout(r, 10));
      expect(fake().client.close).not.toHaveBeenCalled();

      releaseDisk();
      await completing;
      expect(fake().client.close).toHaveBeenCalledWith('store-3/0');
    });

    it('FE-OPFS-04: a write error reaches complete() and releases waiting writes', async () => {
      let releaseDisk: () => void = () => {};
      fake().state.gate = new Promise<void>((resolve) => (releaseDisk = resolve));
      fake().state.failWrite = new Error('QuotaExceededError: disk full');
      const writer = new OpfsWriter('store-4/0');

      const big = new Uint8Array(9 * 1024 * 1024);
      const waiting = writer.writeChunk(0, big);
      releaseDisk();

      await expect(waiting).rejects.toThrow('disk full');
      await expect(writer.complete()).rejects.toThrow('disk full');
      expect(fake().client.close).not.toHaveBeenCalled();
    });

    it('FE-OPFS-05: abort deletes the partial file', async () => {
      const writer = new OpfsWriter('store-5/0');
      await writer.writeChunk(0, new Uint8Array(5));

      await writer.abort();
      expect(fake().files.has('store-5/0')).toBe(false);
    });

    it('FE-OPFS-06: a file that cannot be created rejects ready', async () => {
      fake().state.failOpen = new DOMException('Denied', 'NotAllowedError');
      const writer = new OpfsWriter('store-6/0');
      await expect(writer.ready).rejects.toThrow('Denied');
    });
  });

  describe('MemoryWriter', () => {
    const meta = (size: number): FileMetadata => ({
      id: 'file-1',
      name: 'sample.txt',
      size,
      type: 'text/plain',
      lastModified: Date.now(),
      totalChunks: 2,
      chunkSize: 5,
    });

    it('FE-MEM-01: Accumulates chunks in RAM, creates Blob, and triggers browser download', async () => {
      const writer = new MemoryWriter(meta(10));
      await writer.writeChunk(0, new TextEncoder().encode('Hello'));
      await writer.writeChunk(5, new TextEncoder().encode('World'));

      const clickSpy = vi.fn();
      const anchor = document.createElement('a');
      vi.spyOn(anchor, 'click').mockImplementation(clickSpy);
      vi.spyOn(document, 'createElement').mockReturnValue(anchor);
      URL.createObjectURL = vi.fn().mockReturnValue('blob:mock-url');
      URL.revokeObjectURL = vi.fn();

      await writer.complete();

      expect(clickSpy).toHaveBeenCalled();
      expect(anchor.download).toBe('sample.txt');
    });

    it('FE-MEM-02: abort() frees chunk buffer immediately', async () => {
      const writer = new MemoryWriter(meta(1024));
      await writer.writeChunk(0, new Uint8Array(1024));

      await writer.abort();

      expect((writer as unknown as { chunks: Uint8Array[] }).chunks.length).toBe(0);
    });
  });
});
