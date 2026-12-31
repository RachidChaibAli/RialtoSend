import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ALIAS_STORAGE_KEY, AliasSession, LOCK_WAIT_MS } from '../src/services/aliasSession';

const ALIAS = 'Red Fox#000001';

/** Minimal Web Locks: exclusive locks, a queue, and abort while waiting. */
class FakeLocks {
  private held = new Map<string, Promise<void>>();

  async request(name: string, { signal }: { signal: AbortSignal }, callback: () => Promise<void>): Promise<void> {
    while (this.held.has(name)) {
      await Promise.race([
        this.held.get(name),
        new Promise((_, reject) => signal.addEventListener('abort', () => reject(new DOMException('', 'AbortError')))),
      ]);
    }
    const done = callback();
    this.held.set(name, done);
    await done;
    this.held.delete(name);
  }
}

function setLocks(locks: FakeLocks | undefined): void {
  Object.defineProperty(navigator, 'locks', { value: locks, configurable: true });
}

describe('AliasSession (FE-ALIAS)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    sessionStorage.clear();
    setLocks(new FakeLocks());
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    setLocks(undefined);
  });

  it('FE-ALIAS-01: starts without a token, then returns the saved one', async () => {
    const session = new AliasSession();
    expect(await session.claim()).toBeNull();

    session.save(ALIAS, 'token');

    expect(await session.claim()).toBe('token');
  });

  it('FE-ALIAS-02: a duplicated tab discards the copied token and the original keeps its own', async () => {
    const original = new AliasSession();
    original.save(ALIAS, 'token');

    const claim = new AliasSession().claim();
    await vi.advanceTimersByTimeAsync(LOCK_WAIT_MS);

    expect(await claim).toBeNull();
    expect(sessionStorage.getItem(ALIAS_STORAGE_KEY)).toBeNull();
    expect(await original.claim()).toBe('token');
  });

  it('FE-ALIAS-03: a reload waits for the old page to release the alias', async () => {
    const oldPage = new AliasSession();
    oldPage.save(ALIAS, 'token');
    const stored = sessionStorage.getItem(ALIAS_STORAGE_KEY) ?? '';

    const claim = new AliasSession().claim();
    await vi.advanceTimersByTimeAsync(LOCK_WAIT_MS / 2);
    oldPage.discard();
    sessionStorage.setItem(ALIAS_STORAGE_KEY, stored);

    expect(await claim).toBe('token');
  });

  it('FE-ALIAS-04: without Web Locks the stored token is still used, with a warning', async () => {
    setLocks(undefined);
    new AliasSession().save(ALIAS, 'token');

    expect(await new AliasSession().claim()).toBe('token');
    expect(console.warn).toHaveBeenCalled();
  });

  it('FE-ALIAS-05: blocked storage keeps the token in memory, with a warning', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('', 'SecurityError');
    });
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('', 'SecurityError');
    });
    const session = new AliasSession();
    expect(await session.claim()).toBeNull();

    session.save(ALIAS, 'token');

    expect(await session.claim()).toBe('token');
    expect(console.warn).toHaveBeenCalled();
  });

  it('FE-ALIAS-06: malformed stored data is ignored', async () => {
    sessionStorage.setItem(ALIAS_STORAGE_KEY, 'not json');
    expect(await new AliasSession().claim()).toBeNull();
  });
});
