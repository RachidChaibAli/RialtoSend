import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import {
  RECONNECTING_NOTICE_DELAY_MS,
  RECOVERY_ATTEMPT_MS,
  RECOVERY_SILENCE_MS,
  RECOVERY_TIMEOUT_MS,
  useConnectionStore,
  WEBRTC_DISCONNECT_GRACE_MS,
} from '../src/stores/useConnectionStore';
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

function emitChannelsClosed(): void {
  for (const listener of (webrtcService as unknown as { channelsClosedListeners: Set<() => void> }).channelsClosedListeners) {
    listener();
  }
}

function emitSocketOpen(): void {
  for (const listener of (signalingService as unknown as { statusListeners: Set<Listener<'connected'>> }).statusListeners) {
    listener('connected');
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
    vi.spyOn(webrtcService, 'reconnect').mockResolvedValue(undefined);
    vi.spyOn(webrtcService, 'close').mockImplementation(() => {});
    vi.spyOn(webrtcService, 'closeConnection').mockImplementation(() => {});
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
    emitServerMessage({ type: 'pair_accepted', peerId: 'b', peerDisplayName: 'Blue Mango#7741', initiator: true, pairToken: 't' });

    emitWebrtcState('failed');

    const state = useConnectionStore.getState();
    expect(sendSpy).toHaveBeenCalledWith({ type: 'leave_pair' });
    expect(state.pairState).toBe('idle');
    expect(state.error).toBe('p2pFailed');
  });

  it('FE-CON-05: WebRTC failing after it connected keeps the pair', () => {
    vi.spyOn(signalingService, 'send').mockReturnValue(true);
    emitServerMessage({ type: 'pair_accepted', peerId: 'b', peerDisplayName: 'Blue Mango#7741', initiator: true, pairToken: 't' });
    emitWebrtcState('connected');

    emitWebrtcState('failed');

    expect(useConnectionStore.getState()).toMatchObject({ pairState: 'paired', error: null, reconnecting: true });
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
    ['pair_resume_failed', () => emitServerMessage({ type: 'pair_resume_failed' })],
  ])('FE-CON-09: on %s active transfers are failed and finished ones are kept', (_label, endPair) => {
    vi.spyOn(signalingService, 'send').mockReturnValue(true);
    emitServerMessage({ type: 'pair_accepted', peerId: 'b', peerDisplayName: 'Blue Mango#7741', initiator: true, pairToken: 't' });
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
    emitServerMessage({ type: 'pair_accepted', peerId: 'b', peerDisplayName: 'Blue Mango#7741', initiator: false, pairToken: 't' });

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

  describe('signaling lost while paired', () => {
    let forgetPair: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      forgetPair = vi.spyOn(signalingService, 'forgetPair');
      vi.spyOn(signalingService, 'send').mockReturnValue(false);
      emitServerMessage({ type: 'welcome', sessionId: 'a', displayName: 'Red Fox#000001', aliasToken: 't' });
      emitServerMessage({ type: 'pair_accepted', peerId: 'b', peerDisplayName: 'Blue Mango#774105', initiator: true, pairToken: 't' });
      vi.mocked(webrtcService.close).mockClear();
      forgetPair.mockClear();
    });

    afterEach(() => {
      vi.useRealTimers();
      useTransferStore.getState().resetSessionTransfers(true);
    });

    function expectKept(): void {
      const state = useConnectionStore.getState();
      expect(state.pairState).toBe('paired');
      expect(state.displayName).toBe('Red Fox#000001');
      expect(useTransferStore.getState().transfers.active.status).toBe('transferring');
      expect(webrtcService.close).not.toHaveBeenCalled();
      expect(forgetPair).not.toHaveBeenCalled();
    }

    function expectEnded(error: string | null): void {
      const state = useConnectionStore.getState();
      expect(state.pairState).toBe('idle');
      expect(state.error).toBe(error);
      expect(webrtcService.close).toHaveBeenCalled();
      expect(forgetPair).toHaveBeenCalled();
    }

    it.each([
      [1006, null],
      [1013, 'serverBusy'],
    ])('FE-CON-16: close code %i keeps the pair and its transfers', (code, error) => {
      emitWebrtcState('connected');
      seedTransfers();

      emitSocketClose(code);
      emitSocketClose(code); // a failed retry

      expectKept();
      expect(useConnectionStore.getState().error).toBe(error);
    });

    it.each([
      [1008, 'rateLimited'],
      [1009, 'invalidMessage'],
      [4001, 'aliasReplaced'],
    ])('FE-CON-17: close code %i ends the pair', (code, error) => {
      emitWebrtcState('connected');
      seedTransfers();

      emitSocketClose(code);

      expectEnded(error);
      expect(useTransferStore.getState().transfers.active.status).toBe('failed');
    });

    it('FE-CON-18: a drop during WebRTC setup ends the pair', () => {
      emitWebrtcState('connecting');
      emitSocketClose(1006);
      expectEnded(null);
    });

    it('FE-CON-19: WebRTC may recover from the same drop within its grace period', () => {
      vi.useFakeTimers();
      emitWebrtcState('connected');
      seedTransfers();
      emitWebrtcState('disconnected');
      emitSocketClose(1006);
      emitWebrtcState('connected');
      vi.advanceTimersByTime(60_000);
      expectKept();
    });

    it('FE-CON-20: WebRTC lost while offline ends the pair after the time limit, and failed retries keep the error', () => {
      vi.useFakeTimers();
      emitWebrtcState('connected');
      emitSocketClose(1006);
      emitWebrtcState('disconnected');
      vi.advanceTimersByTime(WEBRTC_DISCONNECT_GRACE_MS + RECOVERY_TIMEOUT_MS - 1);
      expect(useConnectionStore.getState().pairState).toBe('paired');
      expect(webrtcService.reconnect).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expectEnded('connectionLost');

      emitSocketClose(1006);
      expect(useConnectionStore.getState().error).toBe('connectionLost');
    });

    it('FE-CON-21: leaving while offline forgets the pair', () => {
      emitWebrtcState('connected');
      emitSocketClose(1006);
      useConnectionStore.getState().leavePair();
      expectEnded(null);

      // An answer already on its way does not bring the pair back
      emitServerMessage({ type: 'pair_resumed', peerId: 'c', peerDisplayName: 'Blue Mango#774105' });
      expect(useConnectionStore.getState().peerId).toBeNull();
    });

    it('FE-CON-22: pair_resumed updates the peer and keeps the transfers', () => {
      emitWebrtcState('connected');
      seedTransfers();
      emitSocketClose(1006);
      emitServerMessage({ type: 'pair_resumed', peerId: 'b2', peerDisplayName: 'Blue Mango#774105' });
      expectKept();
      expect(useConnectionStore.getState().peerId).toBe('b2');
    });

    it('FE-CON-23: pair_resume_failed ends the pair and fails the active transfers', () => {
      emitWebrtcState('connected');
      seedTransfers();
      emitSocketClose(1006);
      emitServerMessage({ type: 'pair_resume_failed' });
      expectEnded('connectionLost');
      expect(useTransferStore.getState().transfers.active.status).toBe('failed');
      expect(useTransferStore.getState().transfers.done.status).toBe('completed');
    });
  });

  it('FE-CON-24: the online event reconnects until cleanup', () => {
    const available = vi.spyOn(signalingService, 'handleNetworkAvailable').mockImplementation(() => {});
    window.dispatchEvent(new Event('online'));
    expect(available).toHaveBeenCalledTimes(1);
    dispose();
    window.dispatchEvent(new Event('online'));
    expect(available).toHaveBeenCalledTimes(1);
  });

  describe('recovery of a lost direct connection (FE-REC)', () => {
    let send: MockInstance<typeof signalingService.send>;
    let replaceSocket: ReturnType<typeof vi.spyOn>;
    const state = () => useConnectionStore.getState();
    const attempts = () => vi.mocked(webrtcService.reconnect).mock.calls.length;
    const peerSignal = (signalType: 'offer' | 'answer') =>
      emitServerMessage({ type: 'signal', fromSessionId: 'b', signalType, payload: { type: signalType, sdp: 'x', attempt: 2 } });

    function connect(initiator: boolean): void {
      emitServerMessage({ type: 'pair_accepted', peerId: 'b', peerDisplayName: 'Blue Mango#774105', initiator, pairToken: 't' });
      emitWebrtcState('connected');
      seedTransfers();
    }

    function expectKept(): void {
      expect(state().pairState).toBe('paired');
      expect(state().error).toBeNull();
      expect(useTransferStore.getState().transfers.active.status).toBe('transferring');
      expect(send).not.toHaveBeenCalledWith({ type: 'leave_pair' });
    }

    beforeEach(() => {
      vi.useFakeTimers();
      send = vi.spyOn(signalingService, 'send').mockReturnValue(true);
      replaceSocket = vi.spyOn(signalingService, 'replaceSocket').mockReturnValue(true);
    });

    afterEach(() => {
      vi.useRealTimers();
      useTransferStore.getState().resetSessionTransfers(true);
    });

    it('FE-REC-01: the initiator starts an attempt after the grace period, and recovers', () => {
      connect(true);
      const pause = vi.spyOn(useTransferStore.getState(), 'pauseTransfers');
      emitWebrtcState('disconnected');
      vi.advanceTimersByTime(WEBRTC_DISCONNECT_GRACE_MS - 1);
      expect(attempts()).toBe(0);
      expect(pause).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(attempts()).toBe(1);
      expect(pause).toHaveBeenCalledTimes(1);

      emitWebrtcState('connecting');
      emitWebrtcState('connected');
      expect(state()).toMatchObject({ reconnecting: false, showReconnecting: false });
      vi.advanceTimersByTime(RECOVERY_TIMEOUT_MS * 2);
      expect(attempts()).toBe(1);
      expect(replaceSocket).not.toHaveBeenCalled();
      expectKept();
    });

    it.each([
      ['failed', () => emitWebrtcState('failed')],
      ['closed channels', emitChannelsClosed],
    ])('FE-REC-02: %s starts the recovery at once', (_label, lose) => {
      connect(true);
      lose();
      expect(attempts()).toBe(1);
      expectKept();
    });

    it('FE-REC-03: attempts repeat every 10 s, and at once when one fails', () => {
      connect(true);
      emitWebrtcState('failed');
      peerSignal('answer');
      vi.advanceTimersByTime(RECOVERY_ATTEMPT_MS);
      expect(attempts()).toBe(2);
      vi.advanceTimersByTime(RECOVERY_ATTEMPT_MS / 2);
      emitWebrtcState('failed');
      expect(attempts()).toBe(3);
      vi.advanceTimersByTime(RECOVERY_ATTEMPT_MS - 1);
      expect(attempts()).toBe(3);
      vi.advanceTimersByTime(1);
      expect(attempts()).toBe(4);
      expectKept();
    });

    it('FE-REC-04: the other client closes its connection and waits for an offer', () => {
      connect(false);
      emitWebrtcState('failed');
      expect(webrtcService.closeConnection).toHaveBeenCalledTimes(1);
      peerSignal('offer');
      emitWebrtcState('failed');
      vi.advanceTimersByTime(RECOVERY_ATTEMPT_MS * 2);
      expect(attempts()).toBe(0);
      expectKept();
      emitWebrtcState('connected');
      expect(state().reconnecting).toBe(false);
    });

    it('FE-REC-05: an offer before this side notices the loss starts the recovery without closing the new connection', () => {
      connect(false);
      const pause = vi.spyOn(useTransferStore.getState(), 'pauseTransfers');
      peerSignal('offer');
      expect(state().reconnecting).toBe(true);
      expect(pause).toHaveBeenCalledTimes(1);
      expect(webrtcService.closeConnection).not.toHaveBeenCalled();
    });

    it('FE-REC-06: without a socket no attempt is made until pair_resumed', () => {
      connect(true);
      emitSocketClose(1006);
      emitWebrtcState('failed');
      vi.advanceTimersByTime(RECOVERY_ATTEMPT_MS * 2);
      expect(attempts()).toBe(0);

      emitSocketOpen();
      emitServerMessage({ type: 'pair_resumed', peerId: 'b', peerDisplayName: 'Blue Mango#774105' });
      expect(attempts()).toBe(1);
      expectKept();
    });

    it.each([
      [true, 1],
      [false, 0],
    ])('FE-REC-07: pair_resumed ends the grace period (initiator=%s)', (initiator, expected) => {
      connect(initiator);
      emitWebrtcState('disconnected');
      emitServerMessage({ type: 'pair_resumed', peerId: 'b2', peerDisplayName: 'Blue Mango#774105' });
      expect(webrtcService.closeConnection).toHaveBeenCalledTimes(1);
      expect(attempts()).toBe(expected);
    });

    it.each([true, false])('FE-REC-08: after 60 s the pair ends with connectionLost (initiator=%s)', (initiator) => {
      connect(initiator);
      emitWebrtcState('failed');
      vi.advanceTimersByTime(RECOVERY_TIMEOUT_MS - 1);
      expectKept();
      vi.advanceTimersByTime(1);
      expect(send).toHaveBeenCalledWith({ type: 'leave_pair' });
      expect(state()).toMatchObject({ pairState: 'idle', error: 'connectionLost', reconnecting: false });
      expect(useTransferStore.getState().transfers.active.status).toBe('failed');
      const made = attempts();
      vi.advanceTimersByTime(RECOVERY_TIMEOUT_MS);
      expect(attempts()).toBe(made);
    });

    it.each([
      ['the peer leaves', 'peerDisconnected', () => emitServerMessage({ type: 'peer_disconnected', message: 'left' })],
      ['the user leaves', null, () => useConnectionStore.getState().leavePair()],
    ])('FE-REC-09: the recovery stops when %s', (_label, error, leave) => {
      connect(true);
      emitWebrtcState('failed');
      leave();
      vi.advanceTimersByTime(RECOVERY_TIMEOUT_MS * 2);
      expect(attempts()).toBe(1);
      expect(state()).toMatchObject({ pairState: 'idle', error, reconnecting: false, showReconnecting: false });

      // The answer to a signal that was already on its way does not hide the reason.
      emitServerMessage({ type: 'error', code: 'NOT_PAIRED', message: 'not paired' });
      expect(state().error).toBe(error);
    });

    it('FE-REC-10: an invalid description ends only that attempt', () => {
      connect(true);
      emitWebrtcState('failed');
      emitWebrtcError(new Error('Invalid SDP'));
      expectKept();
      expect(attempts()).toBe(1);
      vi.advanceTimersByTime(RECOVERY_ATTEMPT_MS);
      expect(attempts()).toBe(2);
    });

    it('FE-REC-11: channels that close before the first connection do not start a recovery', () => {
      emitServerMessage({ type: 'pair_accepted', peerId: 'b', peerDisplayName: 'Blue Mango#774105', initiator: true, pairToken: 't' });
      emitChannelsClosed();
      expect(state().reconnecting).toBe(false);
      emitWebrtcState('failed');
      expect(state()).toMatchObject({ pairState: 'idle', error: 'p2pFailed' });
      expect(attempts()).toBe(0);
    });

    it('FE-REC-12: a silent socket is replaced once per recovery', () => {
      connect(false);
      emitWebrtcState('failed');
      vi.advanceTimersByTime(RECOVERY_SILENCE_MS - 1);
      expect(replaceSocket).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(replaceSocket).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(RECOVERY_SILENCE_MS * 4);
      expect(replaceSocket).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['a signal', () => peerSignal('offer')],
      ['pair_resumed', () => emitServerMessage({ type: 'pair_resumed', peerId: 'b', peerDisplayName: 'Blue Mango#774105' })],
    ])('FE-REC-13: %s shows that the socket works', (_label, receive) => {
      connect(false);
      emitWebrtcState('failed');
      receive();
      vi.advanceTimersByTime(RECOVERY_SILENCE_MS * 2);
      expect(replaceSocket).not.toHaveBeenCalled();
    });

    it('FE-REC-14: the notice appears after 1 s and a shorter interruption never shows it', () => {
      connect(true);
      emitWebrtcState('disconnected');
      expect(state()).toMatchObject({ reconnecting: true, showReconnecting: false });
      vi.advanceTimersByTime(RECONNECTING_NOTICE_DELAY_MS - 1);
      emitWebrtcState('connected');
      vi.advanceTimersByTime(RECONNECTING_NOTICE_DELAY_MS);
      expect(state()).toMatchObject({ reconnecting: false, showReconnecting: false });

      emitWebrtcState('disconnected');
      vi.advanceTimersByTime(RECONNECTING_NOTICE_DELAY_MS);
      expect(state().showReconnecting).toBe(true);
    });
  });
});
