/**
 * Dedicated worker that owns every OPFS synchronous access handle.
 * Requests run one at a time, in the order they arrive, so a write never
 * overtakes the `open` before it or the `close` after it.
 */
import { INCOMING_DIR, splitKey, type OpfsRequest, type OpfsResponse } from './opfs.protocol';

/** The parts of DedicatedWorkerGlobalScope this worker uses (the app compiles against the DOM lib). */
interface WorkerScope {
  onmessage: ((event: MessageEvent<OpfsRequest>) => void) | null;
  postMessage(message: OpfsResponse): void;
}

const scope = self as unknown as WorkerScope;
const openHandles = new Map<string, FileSystemSyncAccessHandle>();
let queue: Promise<void> = Promise.resolve();

async function incomingDir(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return await root.getDirectoryHandle(INCOMING_DIR, { create: true });
}

async function fileDir(key: string, create: boolean): Promise<{ dir: FileSystemDirectoryHandle; file: string }> {
  const { dir, file } = splitKey(key);
  const parent = await incomingDir();
  return { dir: await parent.getDirectoryHandle(dir, { create }), file };
}

function isNamed(err: unknown, name: string): boolean {
  return err instanceof DOMException && err.name === name;
}

/** Removes a storage directory if it is empty; a non-empty one is kept. */
async function removeDirIfEmpty(name: string): Promise<void> {
  const parent = await incomingDir();
  try {
    await parent.removeEntry(name);
  } catch (err) {
    if (!isNamed(err, 'InvalidModificationError') && !isNamed(err, 'NotFoundError')) throw err;
  }
}

async function open(key: string): Promise<void> {
  if (openHandles.has(key)) throw new Error(`OPFS file already open: ${key}`);
  const { dir, file } = await fileDir(key, true);
  const fileHandle = await dir.getFileHandle(file, { create: true });
  const handle = await fileHandle.createSyncAccessHandle();
  try {
    handle.truncate(0);
  } catch (err) {
    // An unclosed handle would lock the file against removal.
    handle.close();
    throw err;
  }
  openHandles.set(key, handle);
}

function write(key: string, offset: number, data: Uint8Array): void {
  const handle = openHandles.get(key);
  if (!handle) throw new Error(`OPFS file not open: ${key}`);
  const written = handle.write(data, { at: offset });
  if (written !== data.byteLength) {
    throw new Error(`Short OPFS write: ${written} of ${data.byteLength} bytes`);
  }
}

function close(key: string): void {
  const handle = openHandles.get(key);
  if (!handle) throw new Error(`OPFS file not open: ${key}`);
  openHandles.delete(key);
  try {
    handle.flush();
  } finally {
    // Close even when the flush fails (a full disk), so the file can still be removed.
    handle.close();
  }
}

async function remove(key: string): Promise<void> {
  const handle = openHandles.get(key);
  if (handle) {
    openHandles.delete(key);
    handle.close();
  }
  const { dir: dirName } = splitKey(key);
  try {
    const { dir, file } = await fileDir(key, false);
    await dir.removeEntry(file);
  } catch (err) {
    if (!isNamed(err, 'NotFoundError')) throw err;
  }
  await removeDirIfEmpty(dirName);
}

/** Deletes received data older than `maxAgeMs`, skipping files open here or locked by another tab. */
async function sweep(maxAgeMs: number): Promise<void> {
  const parent = await incomingDir();
  const now = Date.now();
  for await (const [dirName, entry] of parent.entries()) {
    if (entry.kind !== 'directory') continue;
    const dir = entry as FileSystemDirectoryHandle;
    for await (const [fileName, fileEntry] of dir.entries()) {
      if (fileEntry.kind !== 'file' || openHandles.has(`${dirName}/${fileName}`)) continue;
      try {
        const file = await (fileEntry as FileSystemFileHandle).getFile();
        if (now - file.lastModified <= maxAgeMs) continue;
        await dir.removeEntry(fileName);
      } catch (err) {
        // Locked by another tab that is still writing it, or already gone.
        if (!isNamed(err, 'NoModificationAllowedError') && !isNamed(err, 'NotFoundError')) throw err;
      }
    }
    await removeDirIfEmpty(dirName);
  }
}

/** Checks that this browser lets the worker open a synchronous access handle. */
async function probe(): Promise<void> {
  const key = `probe-${crypto.randomUUID()}/0`;
  await open(key);
  await remove(key);
}

async function handle(request: OpfsRequest): Promise<void> {
  switch (request.op) {
    case 'probe':
      return await probe();
    case 'open':
      return await open(request.key);
    case 'write':
      return write(request.key, request.offset, request.data);
    case 'close':
      return close(request.key);
    case 'remove':
      return await remove(request.key);
    case 'sweep':
      return await sweep(request.maxAgeMs);
  }
}

scope.onmessage = (event) => {
  const request = event.data;
  queue = queue.then(async () => {
    try {
      await handle(request);
      scope.postMessage({ id: request.id, ok: true });
    } catch (err) {
      const name = err instanceof Error ? err.name : 'Error';
      const message = err instanceof Error ? err.message : String(err);
      scope.postMessage({ id: request.id, ok: false, name, message });
    }
  });
};
