import { opfsClient } from './opfsClient';
import { logger } from '../utils/logger';

/** Where received files are stored: OPFS on disk, or memory when OPFS is unavailable. */
export type StorageMode = 'opfs' | 'memory';

/** Received data older than this is deleted at app start. */
export const LEFTOVER_MAX_AGE_MS = 24 * 60 * 60 * 1000;

let detected: Promise<StorageMode> | null = null;

/** Detects once whether OPFS can be used; the result is cached for the page's lifetime. */
export function detectStorage(): Promise<StorageMode> {
  detected ??= opfsClient.isAvailable().then((available) => (available ? 'opfs' : 'memory'));
  return detected;
}

/** Asks the browser not to evict received data under storage pressure. A refusal only gets logged. */
export async function requestPersistence(): Promise<void> {
  try {
    if (await navigator.storage.persisted()) return;
    const granted = await navigator.storage.persist();
    if (!granted) logger.warn('[Storage] Persistent storage was refused; partial data may be evicted');
  } catch (err) {
    logger.warn('[Storage] Persistent storage request failed:', err);
  }
}

/** Deletes received data left behind by closed or crashed tabs. */
export async function sweepLeftovers(): Promise<void> {
  try {
    if ((await detectStorage()) !== 'opfs') return;
    await opfsClient.sweep(LEFTOVER_MAX_AGE_MS);
  } catch (err) {
    logger.error('[Storage] Cleanup of old received data failed:', err);
  }
}
