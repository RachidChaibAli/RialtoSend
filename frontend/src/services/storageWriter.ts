import type { FileMetadata } from '../types/transfer.types';
import { opfsClient } from './opfsClient';
import { triggerDownload } from './fileExport';
import { logger } from '../utils/logger';

export interface IStorageWriter {
  /** `offset` is the byte position of `chunk` in the file; the receiver checks it is sequential. */
  writeChunk(offset: number, chunk: Uint8Array): Promise<void>;
  /** Resolves once every written byte is stored. */
  complete(): Promise<void>;
  /** Stops writing and discards the partial data. */
  abort(reason?: string): Promise<void>;
}

/** Above this many bytes posted to the worker and not yet confirmed, writeChunk waits. */
export const OPFS_IN_FLIGHT_HIGH_WATER_MARK = 8 * 1024 * 1024;

/**
 * Writes one received file to OPFS through the worker (`opfsClient`).
 * Writes are confirmed asynchronously; a failed write is reported by the next
 * writeChunk or by complete().
 */
export class OpfsWriter implements IStorageWriter {
  /** Resolves when the OPFS file is open; rejects if it cannot be created. */
  readonly ready: Promise<void>;
  private inFlightBytes = 0;
  private inFlight = new Set<Promise<void>>();
  private error: Error | null = null;

  constructor(readonly key: string) {
    this.ready = opfsClient.open(key);
    this.track(this.ready, 0);
  }

  private track(write: Promise<void>, bytes: number): void {
    this.inFlightBytes += bytes;
    const tracked = write
      .catch((err: unknown) => {
        // Writes already queued behind a failed one fail the same way: log the first only.
        if (this.error) return;
        this.error = err instanceof Error ? err : new Error('OPFS write failed', { cause: err });
        logger.error(`[OpfsWriter] ${this.key} failed:`, err);
      })
      .finally(() => {
        this.inFlightBytes -= bytes;
        this.inFlight.delete(tracked);
      });
    this.inFlight.add(tracked);
  }

  async writeChunk(offset: number, chunk: Uint8Array): Promise<void> {
    if (this.error) throw this.error;
    this.track(opfsClient.write(this.key, offset, chunk), chunk.byteLength);
    while (this.inFlightBytes > OPFS_IN_FLIGHT_HIGH_WATER_MARK && !this.error) {
      await Promise.race(this.inFlight);
    }
    if (this.error) throw this.error;
  }

  async complete(): Promise<void> {
    await Promise.all(this.inFlight);
    if (this.error) throw this.error;
    await opfsClient.close(this.key);
  }

  async abort(): Promise<void> {
    // The worker runs requests in order, so the file is removed after any pending write.
    await opfsClient.remove(this.key);
  }
}

/**
 * Fallback when OPFS is unavailable: accumulates the chunks and triggers a
 * browser download on completion.
 */
export class MemoryWriter implements IStorageWriter {
  private chunks: Uint8Array[] = [];

  constructor(private metadata: FileMetadata) {
    logger.debug(`[MemoryWriter] Buffering "${metadata.name}" (${metadata.size} bytes) in memory`);
  }

  async writeChunk(_offset: number, chunk: Uint8Array): Promise<void> {
    this.chunks.push(chunk);
  }

  async complete(): Promise<void> {
    const blob = new Blob(this.chunks, { type: this.metadata.type || 'application/octet-stream' });
    this.chunks = [];
    const url = triggerDownload(blob, this.metadata.name);
    window.setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  async abort(): Promise<void> {
    this.chunks = [];
  }
}
