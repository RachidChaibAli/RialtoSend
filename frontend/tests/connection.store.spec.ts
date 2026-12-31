import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useConnectionStore } from '../src/stores/useConnectionStore';
import { signalingService } from '../src/services/signaling.service';
import { webrtcService } from '../src/services/webrtc.service';
import { useTransferStore } from '../src/stores/useTransferStore';
import type { TransferProgress } from '../src/types/transfer.types';
import type { ServerMessage } from '../src/types/signaling.types';

type Listener<T> = (value: T) => void;

function emitServerMessage(msg: ServerMessage): void {
  for (const listener of (signalingService as unknown as { messageListeners: Set<Listener<ServerMessage>> }).messageListeners) {
    listener(msg);
  }
}

/** Emits a socket close the way the signaling service does: the close code, then the `disconnected` status. */
function emitSocketClose(code: number): void {
  const service = signalingService as unknown as {
    closeListeners: Set<Listener<number>>;
    statusListeners: Set<Listener<'disconnected' | 'connected'>>;
  };
  for (const listener of service.closeListeners) listener(code);
  for (const listener of service.statusListeners) listener('disconnected');
}

function emitWebrtcState(state: RTCPeerConnectionState): void {
  for (const listener of (webrtcService as unknown as { stateListeners: Set<Listener<RTCPeerConnectionState>> }).stateListeners) {
    listener(state);
  }
}

function emitWebrtcError(error: Error): void {
  for (const listener of (webrtcService as unknown as { errorListeners: Set<Listener<Error>> }).errorListeners) {
    listener(error);
  }
}

describe('ConnectionStore (FE-CON)', () => {
  let dispose: () => void;

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(signalingService, 'connect').mockImplementation(() => {});
    vi.spyOn(webrtcService, 'startPair').mockResolvedValue(undefined);
    vi.spyOn(webrtcService, 'close').mockImplementation(() => {});
    useConnectionStore.setState({
      connectionState: 'connected',
      pairState: 'idle',
      peerId: null,
      peerDisplayName: null,
      incomingRequest: null,
      error: null,
      webrtcState: 'new',
    });
    dispose = useConnectionStore.getState().init();
  });

  afterEach(() => {
    dispose();
  });

  it('FE-CON-01: requestPair with the socket down shows an error instead of waiting forever', () => {
    vi.spyOn(signalingService, 'send').mockReturnValue(false);

    useConnectionStore.getState().requestPair('Blue Mango#7741');

    const state = useConnectionStore.getState();
    expect(state.pairState).toBe('idle');
    expect(state.error).toBe('signalingOffline');
  });

  it('FE-CON-02: pair_rejected while an incoming request is shown closes it (requester cancelled)', () => {
    emitServerMessage({ type: 'incoming_request', fromSessionId: 'a', fromDisplayName: 'Red Strawberry#2233' });
    expect(useConnectionStore.getState().incomingRequest).not.toBeNull();

    emitServerMessage({ type: 'pair_rejected', fromSessionId: 'a', message: 'Pairing request was cancelled' });

    const state = useConnectionStore.getState();
    expect(state.incomingRequest).toBeNull();
    expect(state.pairState).toBe('idle');
    expect(state.error).toBe('requestCancelled');
  });

  it('FE-CON-03: pair_rejected for an outgoing request reports a decline', () => {
    vi.spyOn(signalingService, 'send').mockReturnValue(true);
    useConnectionStore.getState().requestPair('Blue Mango#7741');

    emitServerMessage({ type: 'pair_rejected', fromSessionId: 'b', message: 'Peer declined the connection request' });

    expect(useConnectionStore.getState().error).toBe('peerDeclined');
  });

  it('FE-CON-04: WebRTC failing before it ever connected leaves the pair with p2pFailed', () => {
    const sendSpy = vi.spyOn(signalingService, 'send').mockReturnValue(true);
    emitServerMessage({ type: 'pair_accepted', peerId: 'b', peerDisplayName: 'Blue Mango#7741', initiator: true });

    emitWebrtcState('failed');

    const state = useConnectionStore.getState();
    expect(sendSpy).toHaveBeenCalledWith({ type: 'leave_pair' });
    expect(state.pairState).toBe('idle');
    expect(state.error).toBe('p2pFailed');
  });

  it('FE-CON-05: WebRTC failing after it connected reports connectionLost', () => {
    vi.spyOn(signalingService, 'send').mockReturnValue(true);
    emitServerMessage({ type: 'pair_accepted', peerId: 'b', peerDisplayName: 'Blue Mango#7741', initiator: true });
    emitWebrtcState('connected');

    emitWebrtcState('failed');

    expect(useConnectionStore.getState().error).toBe('connectionLost');
  });

  function seedTransfers(): void {
    const base: TransferProgress = {
      fileId: 'done',
      offerId: 'o1',
      name: 'done.bin',
      totalBytes: 10,
      transferredBytes: 10,
      percent: 100,
      speedBytesPerSec: 0,
      etaSeconds: 0,
      status: 'completed',
      direction: 'upload',
    };
    useTransferStore.setState({
      transfers: {
        done: base,
        active: { ...base, fileId: 'active', name: 'active.bin', transferredBytes: 5, percent: 50, status: 'transferring' },
      },
    });
  }

  it.each([
    ['peer_disconnected', () => emitServerMessage({ type: 'peer_disconnected', message: 'Peer left' })],
    ['WebRTC failed', () => emitWebrtcState('failed')],
  ])('FE-CON-09: on %s active transfers are failed and finished ones are kept', (_label, endPair) => {
    vi.spyOn(signalingService, 'send').mockReturnValue(true);
    emitServerMessage({ type: 'pair_accepted', peerId: 'b', peerDisplayName: 'Blue Mango#7741', initiator: true });
    emitWebrtcState('connected');
    seedTransfers();

    endPair();

    const { transfers } = useTransferStore.getState();
    expect(useConnectionStore.getState().pairState).toBe('idle');
    expect(transfers.done.status).toBe('completed');
    expect(transfers.active.status).toBe('failed');
    useTransferStore.getState().resetSessionTransfers(true);
  });

  it('FE-CON-06: a signaling error from WebRTC setup leaves the pair and reaches UI state', () => {
    vi.spyOn(signalingService, 'send').mockReturnValue(true);
    emitServerMessage({ type: 'pair_accepted', peerId: 'b', peerDisplayName: 'Blue Mango#7741', initiator: false });

    emitWebrtcError(new Error('Invalid SDP'));

    const state = useConnectionStore.getState();
    expect(state.pairState).toBe('idle');
    expect(state.error).toBe('p2pFailed');
  });

  it('FE-CON-07: server error codes map to translation keys, not raw text', () => {
    vi.spyOn(signalingService, 'send').mockReturnValue(true);
    useConnectionStore.getState().requestPair('Nobody#0000');

    emitServerMessage({ type: 'error', code: 'PEER_UNAVAILABLE', message: 'Peer is offline, busy, or unavailable' });

    const state = useConnectionStore.getState();
    expect(state.pairState).toBe('idle');
    expect(state.error).toBe('peerUnavailable');
  });

  it('FE-CON-08: cancelRequest sends leave_pair and returns to idle', () => {
    const sendSpy = vi.spyOn(signalingService, 'send').mockReturnValue(true);
    useConnectionStore.getState().requestPair('Blue Mango#7741');

    useConnectionStore.getState().cancelRequest();

    expect(sendSpy).toHaveBeenLastCalledWith({ type: 'leave_pair' });
    expect(useConnectionStore.getState().pairState).toBe('idle');
  });

  it('FE-CON-09: RATE_LIMITED on a pair request returns to idle with rateLimited', () => {
    vi.spyOn(signalingService, 'send').mockReturnValue(true);
    useConnectionStore.getState().requestPair('Blue Mango#774105');

    emitServerMessage({ type: 'error', code: 'RATE_LIMITED', message: 'Too many pairing requests; wait a minute' });

    const state = useConnectionStore.getState();
    expect(state.pairState).toBe('idle');
    expect(state.error).toBe('rateLimited');
  });

  it.each([
    [1008, 'rateLimited'],
    [1009, 'invalidMessage'],
    [1013, 'serverBusy'],
    [4001, 'aliasReplaced'],
    [4002, null],
    [1006, null],
  ] as const)('FE-CON-10: close code %i shows %s', (code, error) => {
    emitSocketClose(code);

    expect(useConnectionStore.getState().error).toBe(error);
  });

  it('FE-CON-11: serverBusy clears once the socket reconnects', () => {
    emitSocketClose(1013);
    const service = signalingService as unknown as { statusListeners: Set<Listener<'connected'>> };
    for (const listener of service.statusListeners) listener('connected');

    expect(useConnectionStore.getState().error).toBeNull();
  });

  it('FE-CON-12: a timed-out request shows requestTimedOut to the requester', () => {
    vi.spyOn(signalingService, 'send').mockReturnValue(true);
    useConnectionStore.getState().requestPair('Blue Mango#774105');

    emitServerMessage({ type: 'pair_rejected', fromSessionId: 'b', message: 'expired', reason: 'timeout' });

    const state = useConnectionStore.getState();
    expect(state.pairState).toBe('idle');
    expect(state.error).toBe('requestTimedOut');
  });

  it('FE-CON-13: a timed-out request closes the target prompt with requestTimedOut', () => {
    emitServerMessage({ type: 'incoming_request', fromSessionId: 'a', fromDisplayName: 'Red Strawberry#022331' });

    emitServerMessage({ type: 'pair_rejected', fromSessionId: 'a', message: 'expired', reason: 'timeout' });

    const state = useConnectionStore.getState();
    expect(state.incomingRequest).toBeNull();
    expect(state.pairState).toBe('idle');
    expect(state.error).toBe('requestTimedOut');
  });

  it('FE-CON-14: aliasReplaced stays visible after reconnecting with a new alias', () => {
    emitSocketClose(4001);
    const service = signalingService as unknown as { statusListeners: Set<Listener<'connected'>> };
    for (const listener of service.statusListeners) listener('connected');
    emitServerMessage({ type: 'welcome', sessionId: 's', displayName: 'Blue Owl#000002', aliasToken: 't' });

    const state = useConnectionStore.getState();
    expect(state.displayName).toBe('Blue Owl#000002');
    expect(state.error).toBe('aliasReplaced');
  });

  it('FE-CON-15: returning to the tab reconnects, hiding it does not, and cleanup stops it', () => {
    const reconnect = vi.spyOn(signalingService, 'reconnectNow').mockImplementation(() => {});
    const visibility = vi.spyOn(document, 'visibilityState', 'get');
    const change = (state: DocumentVisibilityState) => {
      visibility.mockReturnValue(state);
      document.dispatchEvent(new Event('visibilitychange'));
    };

    change('hidden');
    expect(reconnect).not.toHaveBeenCalled();
    change('visible');
    expect(reconnect).toHaveBeenCalledTimes(1);
    dispose();
    change('visible');
    expect(reconnect).toHaveBeenCalledTimes(1);
  });
});
