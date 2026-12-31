import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { aliasSession } from '../src/services/aliasSession';
import { SignalingService } from '../src/services/signaling.service';
import type { ServerMessage } from '../src/types/signaling.types';

class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static instances: FakeSocket[] = [];
  readyState = FakeSocket.CONNECTING;
  sent: unknown[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number; reason: string; wasClean: boolean }) => void) | null = null;

  constructor() {
    FakeSocket.instances.push(this);
  }
  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }
  close(): void {}
  open(): void {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.();
  }
  receive(message: ServerMessage): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  drop(code: number): void {
    this.readyState = 3;
    this.onclose?.({ code, reason: '', wasClean: false });
  }
}

const sockets = FakeSocket.instances;
const flush = () => vi.advanceTimersByTimeAsync(0);
const setVisibility = (state: DocumentVisibilityState) =>
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);

function welcome(displayName: string, aliasToken: string): ServerMessage {
  return { type: 'welcome', sessionId: 's', displayName, aliasToken };
}

describe('SignalingService (FE-SIG)', () => {
  let service: SignalingService;
  let received: ServerMessage[];
  let logged: unknown[];

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', FakeSocket);
    logged = [];
    for (const level of ['debug', 'info', 'warn', 'error'] as const) {
      vi.spyOn(console, level).mockImplementation((...args) => void logged.push(args));
    }
    sockets.length = 0;
    received = [];
    service = new SignalingService();
    service.onMessage((message) => received.push(message));
    service.connect();
    await flush();
    sockets[0].open();
    sockets[0].receive(welcome('Red Fox#000001', 'secret-token'));
  });

  afterEach(() => {
    service.disconnect();
    aliasSession.discard();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('FE-SIG-01: the first connection presents no token', () => {
    expect(sockets[0].sent).toEqual([]);
    expect(received).toHaveLength(1);
  });

  it('FE-SIG-02: a reconnection presents the token first and hides the temporary alias', async () => {
    sockets[0].drop(1006);
    await vi.advanceTimersByTimeAsync(1000);
    sockets[1].open();
    expect(sockets[1].sent).toEqual([{ type: 'resume_alias', token: 'secret-token' }]);

    sockets[1].receive(welcome('Blue Owl#000002', 'other-token'));
    expect(received).toHaveLength(1);
    sockets[1].receive(welcome('Red Fox#000001', 'secret-token'));
    expect(received).toHaveLength(2);
    expect(received[1]).toMatchObject({ displayName: 'Red Fox#000001' });

    expect(JSON.stringify(logged)).toContain('resume_alias');
    expect(JSON.stringify(logged)).not.toMatch(/secret-token|other-token/);
  });

  it('FE-SIG-03: reconnectNow skips the backoff delay and opens a single socket', async () => {
    sockets[0].drop(1006);
    service.reconnectNow();
    await flush();
    expect(sockets).toHaveLength(2);

    service.reconnectNow(); // connecting
    sockets[1].open();
    service.reconnectNow(); // open
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sockets).toHaveLength(2);
  });

  it('FE-SIG-04: 4001 discards the token, so the next connection gets a new alias', async () => {
    sockets[0].drop(4001);
    await vi.advanceTimersByTimeAsync(1000);
    sockets[1].open();
    expect(sockets[1].sent).toEqual([]);
  });

  it('FE-SIG-05: 4002 on a visible tab reconnects at once', async () => {
    setVisibility('visible');
    sockets[0].drop(4002);
    await flush();
    expect(sockets).toHaveLength(2);
  });

  it('FE-SIG-06: 4002 on a hidden tab waits until it is visible', async () => {
    setVisibility('hidden');
    sockets[0].drop(4002);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(sockets).toHaveLength(1);

    service.reconnectNow();
    await flush();
    expect(sockets).toHaveLength(2);
  });
});
