import { logger } from '../utils/logger';

export const ALIAS_STORAGE_KEY = 'rialtosend_alias';

/** How long to wait for the alias lock: on a reload, the old page may not have released it yet. */
export const LOCK_WAIT_MS = 500;

interface StoredAlias {
  alias: string;
  token: string;
}

/**
 * Keeps this tab's alias and the token that recovers it after a dropped connection or a reload.
 *
 * `sessionStorage` is separate for each tab, but duplicating a tab copies it. Each tab holds a
 * Web Lock on its alias, so a copy finds it taken and starts with a new alias.
 */
export class AliasSession {
  private current: StoredAlias | null = null;
  private releaseLock: (() => void) | null = null;

  /** Returns the token to recover this tab's alias, or null to start with a new one. Never rejects. */
  async claim(): Promise<string | null> {
    if (this.current) return this.current.token;
    const stored = this.read();
    if (!stored) return null;
    if (!(await this.lock(stored.alias))) {
      logger.info('[Alias] Another tab is using the stored alias');
      this.discard();
      return null;
    }
    this.current = stored;
    return stored.token;
  }

  /** Stores the alias the server assigned to this tab. */
  save(alias: string, token: string): void {
    const isSameAlias = this.current?.alias === alias;
    this.current = { alias, token };
    try {
      sessionStorage.setItem(ALIAS_STORAGE_KEY, JSON.stringify(this.current));
    } catch (err) {
      logger.warn('[Alias] Cannot store the alias; a reload will assign a new one:', err);
    }
    if (isSameAlias) return;
    this.unlock();
    void this.lock(alias);
  }

  discard(): void {
    this.current = null;
    this.unlock();
    try {
      sessionStorage.removeItem(ALIAS_STORAGE_KEY);
    } catch (err) {
      logger.warn('[Alias] Cannot clear the stored alias:', err);
    }
  }

  private read(): StoredAlias | null {
    try {
      const raw = sessionStorage.getItem(ALIAS_STORAGE_KEY);
      if (!raw) return null;
      const { alias, token } = JSON.parse(raw) as Partial<StoredAlias>;
      return alias && token ? { alias, token } : null;
    } catch (err) {
      logger.warn('[Alias] Cannot read the stored alias:', err);
      return null;
    }
  }

  private unlock(): void {
    this.releaseLock?.();
    this.releaseLock = null;
  }

  /** Holds the alias lock until `unlock` or until the page goes away. Resolves to false if another tab has it. */
  private lock(alias: string): Promise<boolean> {
    if (!navigator.locks) {
      logger.warn('[Alias] Web Locks are unavailable; a duplicated tab will take over the alias');
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), LOCK_WAIT_MS);
      navigator.locks
        .request(`rialtosend-alias:${alias}`, { signal: controller.signal }, () => {
          window.clearTimeout(timer);
          return new Promise<void>((release) => {
            this.releaseLock = release;
            resolve(true);
          });
        })
        .catch((err: unknown) => {
          window.clearTimeout(timer);
          if (!controller.signal.aborted) logger.warn('[Alias] Cannot lock the alias:', err);
          // Only a lock held elsewhere means that another tab uses the alias
          resolve(!controller.signal.aborted);
        });
    });
  }
}

export const aliasSession = new AliasSession();
