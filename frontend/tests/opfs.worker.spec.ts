import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import type { OpfsRequest, OpfsResponse } from '../src/services/opfs.protocol';

const HOUR = 60 * 60 * 1000;

class FakeSyncHandle {
  bytes = new Uint8Array(0);
  closed = false;
  write(data: Uint8Array, options?: { at?: number }) {
    const at = options?.at ?? 0;
    const grown = new Uint8Array(Math.max(this.bytes.byteLength, at + data.byteLength));
    grown.set(this.bytes);
    grown.set(data, at);
    this.bytes = grown;
    return data.byteLength;
  }
  truncate(size: number) {
    this.bytes = this.bytes.slice(0, size);
  }
  getSize() {
    return this.bytes.byteLength;
  }
  flush() {}
  close() {
    this.closed = true;
  }
}

class FakeFile {
  readonly kind = 'file';
  handle: FakeSyncHandle | null = null;
  constructor(
    public lastModified: number,
    public locked = false
  ) {}
  async getFile() {
    if (this.locked) throw new DOMException('Locked', 'NoModificationAllowedError');
    return { lastModified: this.lastModified };
  }
  async createSyncAccessHandle() {
    this.handle = new FakeSyncHandle();
    return this.handle;
  }
}

class FakeDir {
  readonly kind = 'directory';
  children = new Map<string, FakeDir | FakeFile>();
  async getDirectoryHandle(name: string, options?: { create?: boolean }) {
    let child = this.children.get(name);
    if (!child && options?.create) this.children.set(name, (child = new FakeDir()));
    if (!(child instanceof FakeDir)) throw new DOMException('Not found', 'NotFoundError');
    return child;
  }
  async getFileHandle(name: string, options?: { create?: boolean }) {
    let child = this.children.get(name);
    if (!child && options?.create) this.children.set(name, (child = new FakeFile(Date.now())));
    if (!(child instanceof FakeFile)) throw new DOMException('Not found', 'NotFoundError');
    return child;
  }
  async removeEntry(name: string) {
    const child = this.children.get(name);
    if (!child) throw new DOMException('Not found', 'NotFoundError');
    if (child instanceof FakeDir && child.children.size > 0) throw new DOMException('Not empty', 'InvalidModificationError');
    this.children.delete(name);
  }
  async *entries(): AsyncGenerator<[string, FakeDir | FakeFile]> {
    for (const entry of [...this.children.entries()]) yield entry;
  }
}

const root = new FakeDir();
const responses: OpfsResponse[] = [];
const originalStorage = navigator.storage;

/** Sends a request to the worker module and waits for its response. */
async function send(request: OpfsRequest): Promise<OpfsResponse> {
  window.onmessage?.(new MessageEvent('message', { data: request }));
  await vi.waitFor(() => {
    if (!responses.some((r) => r.id === request.id)) throw new Error('No response yet');
  });
  return responses.find((r) => r.id === request.id) as OpfsResponse;
}

describe('OPFS worker (FE-WRK)', () => {
  beforeAll(async () => {
    Object.defineProperty(navigator, 'storage', { value: { getDirectory: async () => root }, configurable: true });
    vi.spyOn(window, 'postMessage').mockImplementation((message: unknown) => void responses.push(message as OpfsResponse));
    await import('../src/services/opfs.worker');
  });

  afterAll(() => {
    Object.defineProperty(navigator, 'storage', { value: originalStorage, configurable: true });
    vi.restoreAllMocks();
  });

  it('FE-WRK-01: writes at explicit offsets and flushes on close', async () => {
    expect((await send({ id: 1, op: 'open', key: 's1/0' })).ok).toBe(true);
    await send({ id: 2, op: 'write', key: 's1/0', offset: 2, data: new Uint8Array([3, 4]) });
    await send({ id: 3, op: 'write', key: 's1/0', offset: 0, data: new Uint8Array([1, 2]) });
    expect((await send({ id: 4, op: 'close', key: 's1/0' })).ok).toBe(true);

    const file = (await (await (await root.getDirectoryHandle('incoming')).getDirectoryHandle('s1')).getFileHandle('0')) as FakeFile;
    expect([...(file.handle?.bytes ?? [])]).toEqual([1, 2, 3, 4]);
    expect(file.handle?.closed).toBe(true);
  });

  it('FE-WRK-02: a write to a file that is not open fails', async () => {
    const response = await send({ id: 5, op: 'write', key: 'nope/0', offset: 0, data: new Uint8Array(1) });
    expect(response.ok).toBe(false);
  });

  it('FE-WRK-03: the sweep deletes old data, keeps recent and locked files, and drops empty folders', async () => {
    const incoming = await root.getDirectoryHandle('incoming', { create: true });
    incoming.children.clear();
    const old = await incoming.getDirectoryHandle('old', { create: true });
    old.children.set('0', new FakeFile(Date.now() - 25 * HOUR));
    const mixed = await incoming.getDirectoryHandle('mixed', { create: true });
    mixed.children.set('0', new FakeFile(Date.now() - 25 * HOUR));
    mixed.children.set('1', new FakeFile(Date.now() - HOUR));
    const locked = await incoming.getDirectoryHandle('locked', { create: true });
    locked.children.set('0', new FakeFile(Date.now() - 25 * HOUR, true));

    expect((await send({ id: 6, op: 'sweep', maxAgeMs: 24 * HOUR })).ok).toBe(true);

    expect(incoming.children.has('old')).toBe(false);
    expect([...mixed.children.keys()]).toEqual(['1']);
    expect(locked.children.has('0')).toBe(true);
  });

  it('FE-WRK-04: remove closes an open file and deletes it with its empty folder', async () => {
    await send({ id: 7, op: 'open', key: 's2/0' });
    expect((await send({ id: 8, op: 'remove', key: 's2/0' })).ok).toBe(true);
    const incoming = await root.getDirectoryHandle('incoming');
    expect(incoming.children.has('s2')).toBe(false);
  });
});
