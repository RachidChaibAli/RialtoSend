import { vi } from 'vitest';

interface FakeFile {
  bytes: Uint8Array;
  open: boolean;
}

/** In-memory stand-in for `opfsClient`: jsdom has neither OPFS nor workers. */
export function createFakeOpfs() {
  const files = new Map<string, FakeFile>();
  const state = {
    available: false,
    /** While set, every write waits for it, like a slow disk. */
    gate: null as Promise<void> | null,
    failWrite: null as Error | null,
    failOpen: null as Error | null,
  };

  const client = {
    isAvailable: vi.fn(async () => state.available),
    open: vi.fn(async (key: string) => {
      if (state.failOpen) throw state.failOpen;
      files.set(key, { bytes: new Uint8Array(0), open: true });
    }),
    write: vi.fn(async (key: string, offset: number, data: Uint8Array) => {
      if (state.gate) await state.gate;
      if (state.failWrite) throw state.failWrite;
      const file = files.get(key);
      if (!file?.open) throw new Error(`OPFS file not open: ${key}`);
      const end = offset + data.byteLength;
      if (end > file.bytes.byteLength) {
        const grown = new Uint8Array(end);
        grown.set(file.bytes);
        file.bytes = grown;
      }
      file.bytes.set(data, offset);
    }),
    close: vi.fn(async (key: string) => {
      const file = files.get(key);
      if (!file?.open) throw new Error(`OPFS file not open: ${key}`);
      file.open = false;
    }),
    remove: vi.fn(async (key: string) => {
      files.delete(key);
    }),
    sweep: vi.fn(async () => {}),
    getFile: vi.fn(async (key: string) => {
      const file = files.get(key);
      if (!file || file.open) throw new DOMException('Not found', 'NotFoundError');
      const bytes = file.bytes;
      // jsdom's Blob has no stream(); the export copies through it.
      return Object.assign(new File([bytes], key), {
        stream: () =>
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(bytes);
              controller.close();
            },
          }),
      });
    }),
  };

  const reset = () => {
    files.clear();
    state.available = false;
    state.gate = null;
    state.failWrite = null;
    state.failOpen = null;
    for (const fn of Object.values(client)) fn.mockClear();
  };

  return { client, files, state, reset };
}
