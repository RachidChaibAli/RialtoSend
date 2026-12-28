import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const storage = navigator.storage;

function setStorage(value: Partial<StorageManager> | undefined) {
  Object.defineProperty(navigator, 'storage', { value, configurable: true });
}

/** Each test loads a fresh module, because detection is cached for the page's lifetime. */
async function loadSupport() {
  vi.resetModules();
  return await import('../src/services/storageSupport');
}

describe('Storage support (FE-SUP)', () => {
  beforeEach(() => vi.restoreAllMocks());
  afterEach(() => setStorage(storage));

  it('FE-SUP-01: without getDirectory, files stay in memory', async () => {
    setStorage(undefined);
    const { detectStorage } = await loadSupport();
    expect(await detectStorage()).toBe('memory');
  });

  it('FE-SUP-02: a getDirectory that throws (private mode) means memory', async () => {
    setStorage({ getDirectory: vi.fn().mockRejectedValue(new DOMException('Denied', 'SecurityError')) });
    vi.stubGlobal('Worker', class {});
    try {
      const { detectStorage } = await loadSupport();
      expect(await detectStorage()).toBe('memory');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('FE-SUP-04: a refused persistence request does not throw', async () => {
    setStorage({ persisted: vi.fn().mockResolvedValue(false), persist: vi.fn().mockResolvedValue(false) });
    const { requestPersistence } = await loadSupport();
    await expect(requestPersistence()).resolves.toBeUndefined();
  });
});
