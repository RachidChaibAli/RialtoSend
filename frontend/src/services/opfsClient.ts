import { INCOMING_DIR, splitKey, type OpfsRequest, type OpfsResponse } from './opfs.protocol';
import { logger } from '../utils/logger';

/** Distributes `Omit` over a union, so each request keeps its own fields. */
type WithoutId<T> = T extends unknown ? Omit<T, 'id'> : never;

interface Pending {
  resolve: () => void;
  reject: (err: Error) => void;
}

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, Pending>();

function workerError(response: Extract<OpfsResponse, { ok: false }>): Error {
  const err = new Error(response.message);
  err.name = response.name;
  return err;
}

function getWorker(): Worker {
  if (worker) return worker;
  const created = new Worker(new URL('./opfs.worker.ts', import.meta.url), { type: 'module' });
  created.onmessage = (event: MessageEvent<OpfsResponse>) => {
    const response = event.data;
    const request = pending.get(response.id);
    if (!request) return;
    pending.delete(response.id);
    if (response.ok) request.resolve();
    else request.reject(workerError(response));
  };
  created.onerror = (event) => {
    logger.error('[OPFS] Worker failed:', event.message);
    const err = new Error(`OPFS worker failed: ${event.message}`);
    for (const request of pending.values()) request.reject(err);
    pending.clear();
    worker = null;
  };
  worker = created;
  return created;
}

function request(message: WithoutId<OpfsRequest>, transfer: Transferable[] = []): Promise<void> {
  const id = nextId++;
  return new Promise<void>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    getWorker().postMessage({ ...message, id }, transfer);
  });
}

async function fileHandle(key: string): Promise<FileSystemFileHandle> {
  const { dir, file } = splitKey(key);
  const root = await navigator.storage.getDirectory();
  const incoming = await root.getDirectoryHandle(INCOMING_DIR);
  return await (await incoming.getDirectoryHandle(dir)).getFileHandle(file);
}

/** Main-thread access to received files in the Origin Private File System. */
export const opfsClient = {
  /** True when this browser lets a worker write OPFS files synchronously. */
  async isAvailable(): Promise<boolean> {
    if (typeof navigator === 'undefined' || typeof navigator.storage?.getDirectory !== 'function' || typeof Worker === 'undefined') {
      return false;
    }
    try {
      await navigator.storage.getDirectory();
      await request({ op: 'probe' });
      return true;
    } catch (err) {
      // A full disk is not missing OPFS: buffering in memory instead would exhaust the tab.
      if (err instanceof Error && err.name === 'QuotaExceededError') {
        logger.warn('[OPFS] Storage is full:', err);
        return true;
      }
      logger.warn('[OPFS] Not available, received files stay in memory:', err);
      return false;
    }
  },

  /** Creates or truncates the file for `key` and keeps it open for writing. */
  open(key: string): Promise<void> {
    return request({ op: 'open', key });
  },

  /** Writes `data` at `offset`. The underlying buffer is transferred to the worker and must not be reused. */
  write(key: string, offset: number, data: Uint8Array): Promise<void> {
    return request({ op: 'write', key, offset, data }, [data.buffer]);
  },

  /** Flushes and closes the file: after this its data is stored. */
  close(key: string): Promise<void> {
    return request({ op: 'close', key });
  },

  remove(key: string): Promise<void> {
    return request({ op: 'remove', key });
  },

  sweep(maxAgeMs: number): Promise<void> {
    return request({ op: 'sweep', maxAgeMs });
  },

  /** A disk-backed File for a closed key; reading it does not load it into memory. */
  async getFile(key: string): Promise<File> {
    return await (await fileHandle(key)).getFile();
  },
};

export type OpfsClient = typeof opfsClient;
