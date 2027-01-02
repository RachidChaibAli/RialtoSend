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

  const pairAccepted: ServerMessage = {
    type: 'pair_accepted',
    peerId: 'b',
    peerDisplayName: 'Blue Mango#774105',
    initiator: true,
    pairToken: 'pair-secret',
  };

  async function reconnectWhilePaired(): Promise<FakeSocket> {
    sockets[0].receive(pairAccepted);
    sockets[0].drop(1006);
    await vi.advanceTimersByTimeAsync(1000);
    sockets[1].open();
    return sockets[1];
  }

  it('FE-SIG-07: a paired client returns to its pair and hides the temporary alias', async () => {
    const socket = await reconnectWhilePaired();
    expect(socket.sent).toEqual([{ type: 'resume_pair', token: 'pair-secret' }]);
    received.length = 0;

    socket.receive(welcome('Blue Owl#000002', 'other-token'));
    expect(received).toEqual([]);
    socket.receive(welcome('Red Fox#000001', 'secret-token'));
    socket.receive({ type: 'pair_resumed', peerId: 'b', peerDisplayName: 'Blue Mango#774105' });
    expect(received.map((m) => m.type)).toEqual(['welcome', 'pair_resumed']);
    expect(socket.sent).toHaveLength(1);

    // The same token serves for the next drop
    socket.drop(1006);
    await vi.advanceTimersByTimeAsync(1000);
    sockets[2].open();
    expect(sockets[2].sent).toEqual([{ type: 'resume_pair', token: 'pair-secret' }]);

    expect(JSON.stringify(logged)).toContain('resume_pair');
    expect(JSON.stringify(logged)).not.toMatch(/pair-secret|secret-token|other-token/);
  });

  it.each<ServerMessage>([
    { type: 'pair_resume_failed' },
    { type: 'error', code: 'INVALID_MESSAGE', message: 'Invalid message schema or unknown type' },
  ])('FE-SIG-08: on $type the client recovers only its alias', async (answer) => {
    const socket = await reconnectWhilePaired();
    received.length = 0;
    socket.receive(welcome('Blue Owl#000002', 'other-token'));
    socket.receive(answer);

    expect(received).toEqual([{ type: 'pair_resume_failed' }]);
    expect(socket.sent[1]).toEqual({ type: 'resume_alias', token: 'secret-token' });
    socket.receive(welcome('Red Fox#000001', 'secret-token'));
    expect(received[1]).toMatchObject({ displayName: 'Red Fox#000001' });
  });

  it('FE-SIG-09: after forgetPair the client does not return to the pair', async () => {
    sockets[0].receive(pairAccepted);
    service.forgetPair();
    sockets[0].drop(1006);
    await vi.advanceTimersByTimeAsync(1000);
    sockets[1].open();
    expect(sockets[1].sent).toEqual([{ type: 'resume_alias', token: 'secret-token' }]);
  });

  it.each([
    ['paired', true, 5_000],
    ['unpaired', false, 30_000],
  ])('FE-SIG-10: the delay between attempts while %s is capped', async (_label, isPaired, cap) => {
    if (isPaired) sockets[0].receive(pairAccepted);
    for (let i = 0; i < 7; i++) {
      sockets[i].drop(1006);
      await vi.advanceTimersByTimeAsync(cap);
      expect(sockets).toHaveLength(i + 2);
    }
    sockets[7].drop(1006);
    await vi.advanceTimersByTimeAsync(cap - 1);
    expect(sockets).toHaveLength(8);
  });

  it('FE-SIG-11: the network coming back skips the delay, but does not wake an idle hidden tab', async () => {
    sockets[0].drop(1006);
    service.handleNetworkAvailable();
    await flush();
    expect(sockets).toHaveLength(2);

    sockets[1].open();
    service.handleNetworkAvailable();
    await flush();
    expect(sockets).toHaveLength(2);

    setVisibility('hidden');
    sockets[1].drop(4002);
    service.handleNetworkAvailable();
    await flush();
    expect(sockets).toHaveLength(2);
  });

  it('FE-SIG-12: replaceSocket resumes the pair on a new socket and ignores the old one', async () => {
    sockets[0].receive(pairAccepted);
    const close = vi.spyOn(sockets[0], 'close');
    const closeListener = vi.fn();
    service.onClose(closeListener);

    expect(service.replaceSocket()).toBe(true);
    await flush();
    expect(close).toHaveBeenCalledWith();
    expect(sockets).toHaveLength(2);
    sockets[1].open();
    expect(sockets[1].sent).toEqual([{ type: 'resume_pair', token: 'pair-secret' }]);

    received.length = 0;
    sockets[0].receive({ type: 'peer_disconnected', message: 'late' });
    sockets[0].drop(4001);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(received).toEqual([]);
    expect(closeListener).not.toHaveBeenCalled();
    expect(sockets).toHaveLength(2);
  });

  it('FE-SIG-13: replaceSocket does nothing while no socket is open', async () => {
    sockets[0].drop(1006);
    expect(service.replaceSocket()).toBe(false);
    await flush();
    expect(sockets).toHaveLength(1);
  });
});
