import { create } from 'zustand';
import type { ConnectionState, ErrorCode, PairState } from '../types/signaling.types';
import type { AppTranslations } from '../i18n/translations';
import { signalingService } from '../services/signaling.service';
import { webrtcService } from '../services/webrtc.service';
import { useTransferStore } from './useTransferStore';
import { logger } from '../utils/logger';

/** Key into the `errors` translations. Stored instead of text so the UI language can change later. */
export type ConnectionErrorKey = keyof AppTranslations['errors'];

/** How long a `disconnected` WebRTC connection may take to recover by itself before it is rebuilt. */
export const WEBRTC_DISCONNECT_GRACE_MS = 6000;
/** How long the recovery of a lost connection may last before the pair is dropped. */
export const RECOVERY_TIMEOUT_MS = 60000;
/** How long one attempt may take to connect before the initiator starts another. */
export const RECOVERY_ATTEMPT_MS = 10000;
/** How long a recovery waits for a sign of life on the signaling socket before replacing it. */
export const RECOVERY_SILENCE_MS = 10000;
/** An interruption shorter than this is not shown, so the notice does not flash. */
export const RECONNECTING_NOTICE_DELAY_MS = 1000;

const SERVER_ERROR_KEYS: Record<ErrorCode, ConnectionErrorKey> = {
  PEER_UNAVAILABLE: 'peerUnavailable',
  INVALID_STATE: 'invalidState',
  NOT_PAIRED: 'notPaired',
  INVALID_MESSAGE: 'invalidMessage',
  RATE_LIMITED: 'rateLimited',
};

/** Close codes the server uses on purpose (see docs/WEBSOCKET_PROTOCOL.md); others need no message. */
const CLOSE_CODE_ERROR_KEYS: Partial<Record<number, ConnectionErrorKey>> = {
  1008: 'rateLimited',
  1009: 'invalidMessage',
  1013: 'serverBusy',
  4001: 'aliasReplaced',
};

/** Closes after which the server no longer holds the pair. */
const PAIR_ENDING_CLOSE_CODES: readonly number[] = [1008, 1009, 4001];

interface ConnectionStore {
  connectionState: ConnectionState;
  pairState: PairState;
  sessionId: string | null;
  displayName: string | null;
  peerId: string | null;
  peerDisplayName: string | null;
  incomingRequest: { fromSessionId: string; fromDisplayName: string } | null;
  error: ConnectionErrorKey | null;
  webrtcState: RTCPeerConnectionState;
  /** An established direct connection is interrupted, until it recovers or the pair ends. */
  reconnecting: boolean;
  /** `reconnecting` has lasted long enough to show it. */
  showReconnecting: boolean;

  // Actions
  init: () => () => void;
  requestPair: (target: string) => void;
  cancelRequest: () => void;
  acceptPair: () => void;
  rejectPair: () => void;
  leavePair: () => void;
  clearError: () => void;
}

const UNPAIRED_STATE = {
  pairState: 'idle',
  peerId: null,
  peerDisplayName: null,
  incomingRequest: null,
  webrtcState: 'new',
  reconnecting: false,
  showReconnecting: false,
} as const satisfies Partial<ConnectionStore>;

type Timer = ReturnType<typeof setTimeout>;

/** The timers of a recovery in progress. */
interface Recovery {
  limit: Timer;
  silence: Timer;
  /** Initiator only. */
  attempt?: Timer;
}

export const useConnectionStore = create<ConnectionStore>((set, get) => {
  let isInitiator = false;
  // Distinguishes "never connected" (no direct route) from "connection lost".
  let webrtcEverConnected = false;
  let graceTimer: Timer | undefined;
  let noticeTimer: Timer | undefined;
  let recovery: Recovery | null = null;

  const clearGraceTimer = () => {
    clearTimeout(graceTimer);
    graceTimer = undefined;
  };

  /** Stops the grace period and the recovery, whatever their outcome. */
  const stopRecovery = () => {
    clearGraceTimer();
    clearTimeout(noticeTimer);
    noticeTimer = undefined;
    if (recovery) {
      clearTimeout(recovery.limit);
      clearTimeout(recovery.silence);
      clearTimeout(recovery.attempt);
      recovery = null;
    }
  };

  /** Tears down WebRTC, fails active transfers (keeping the history) and returns to idle, optionally showing an error. */
  const dropPair = (error: ConnectionErrorKey | null) => {
    stopRecovery();
    signalingService.forgetPair();
    webrtcService.close();
    useTransferStore.getState().resetSessionTransfers(false);
    set({ ...UNPAIRED_STATE, error });
  };

  /** Leaves the pair on the server too, for failures detected on this side. */
  const abandonPair = (error: ConnectionErrorKey) => {
    if (get().pairState !== 'paired') return;
    signalingService.send({ type: 'leave_pair' });
    dropPair(error);
  };

  const markReconnecting = () => {
    if (get().reconnecting) return;
    set({ reconnecting: true });
    noticeTimer = setTimeout(() => set({ showReconnecting: true }), RECONNECTING_NOTICE_DELAY_MS);
  };

  /** Initiator only: replaces the connection, and keeps doing so until an attempt connects. */
  const startAttempt = () => {
    if (!recovery) return;
    clearTimeout(recovery.attempt);
    recovery.attempt = setTimeout(startAttempt, RECOVERY_ATTEMPT_MS);
    // Without a socket the offer would be lost; `pair_resumed` starts the attempt.
    if (get().connectionState !== 'connected') return;
    webrtcService.reconnect().catch(() => {
      // Already reported through webrtcService.onError.
    });
  };

  /** Keeps the pair and rebuilds its lost connection. `isReplaced`: the peer's offer has already started a new one. */
  const beginRecovery = (isReplaced = false) => {
    if (recovery || get().pairState !== 'paired') return;
    logger.warn('[Connection] Direct connection lost, rebuilding it');
    clearGraceTimer();
    markReconnecting();
    set({ webrtcState: 'disconnected' });
    useTransferStore.getState().pauseTransfers();
    recovery = {
      limit: setTimeout(() => {
        logger.error('[Connection] The direct connection did not recover, leaving the pair');
        abandonPair('connectionLost');
      }, RECOVERY_TIMEOUT_MS),
      silence: setTimeout(() => signalingService.replaceSocket(), RECOVERY_SILENCE_MS),
    };
    if (!isReplaced) webrtcService.closeConnection();
    if (isInitiator) startAttempt();
  };

  /** The connection, or the current attempt to rebuild it, cannot be used any more. */
  const handleConnectionFailure = () => {
    if (!webrtcEverConnected) {
      abandonPair('p2pFailed');
    } else if (!recovery) {
      beginRecovery();
    } else if (isInitiator) {
      startAttempt();
    } else {
      webrtcService.closeConnection();
    }
  };

  return {
    connectionState: 'disconnected',
    pairState: 'idle',
    sessionId: null,
    displayName: null,
    peerId: null,
    peerDisplayName: null,
    incomingRequest: null,
    error: null,
    webrtcState: 'new',
    reconnecting: false,
    showReconnecting: false,

    init: () => {
      // Set by the close event, which arrives just before the `disconnected` status.
      let closeError: ConnectionErrorKey | null = null;
      let closeEndsPair = false;
      const unsubClose = signalingService.onClose((code) => {
        closeError = CLOSE_CODE_ERROR_KEYS[code] ?? null;
        closeEndsPair = PAIR_ENDING_CLOSE_CODES.includes(code);
        if (closeError) logger.warn(`[Connection] Server closed the connection with code ${code}`);
      });

      const unsubStatus = signalingService.onStatusChange((state) => {
        set({ connectionState: state });
        if (state === 'disconnected') {
          const { pairState, error } = get();
          if (pairState === 'paired' && webrtcEverConnected && !closeEndsPair) {
            // The direct connection does not need the socket, and the server holds the pair for a while.
            logger.warn('[Connection] Signaling lost; keeping the pair until the connection returns');
            if (closeError) set({ error: closeError });
            closeError = null;
            return;
          }
          // The server drops our session with the socket; local pair state is stale.
          // A failed retry must not hide why an earlier pair ended.
          dropPair(closeError ?? (pairState === 'idle' ? error : null));
          closeError = null;
          set({ sessionId: null, displayName: null });
        } else if (state === 'connected' && get().error === 'serverBusy') {
          set({ error: null });
        }
      });

      const unsubMsg = signalingService.onMessage((msg) => {
        switch (msg.type) {
          case 'welcome':
            set({ sessionId: msg.sessionId, displayName: msg.displayName });
            break;

          case 'incoming_request':
            set({
              pairState: 'incoming_request',
              incomingRequest: {
                fromSessionId: msg.fromSessionId,
                fromDisplayName: msg.fromDisplayName,
              },
            });
            break;

          case 'pair_accepted':
            stopRecovery();
            isInitiator = msg.initiator;
            webrtcEverConnected = false;
            set({
              pairState: 'paired',
              peerId: msg.peerId,
              peerDisplayName: msg.peerDisplayName,
              incomingRequest: null,
              error: null,
              webrtcState: 'new',
              reconnecting: false,
              showReconnecting: false,
            });
            webrtcService.startPair(msg.initiator).catch(() => {
              // Already reported through webrtcService.onError.
            });
            break;

          case 'pair_resumed':
            // The user may have left while the answer was on its way.
            if (get().pairState !== 'paired') break;
            logger.info('[Connection] Pair resumed');
            set({ peerId: msg.peerId, peerDisplayName: msg.peerDisplayName });
            if (recovery) {
              clearTimeout(recovery.silence);
              if (isInitiator) startAttempt();
            } else if (graceTimer) {
              handleConnectionFailure();
            }
            break;

          case 'signal':
            if (recovery) {
              clearTimeout(recovery.silence);
            } else if (msg.signalType === 'offer' && webrtcEverConnected) {
              // The peer noticed the loss first. The WebRTC service replaces the connection for every offer.
              beginRecovery(true);
            }
            break;

          case 'pair_resume_failed':
            if (get().pairState !== 'paired') break;
            logger.warn('[Connection] The server no longer holds the pair');
            dropPair('connectionLost');
            break;

          case 'pair_rejected': {
            // Requester: the target declined. Target: the requester cancelled or left.
            // Either side: the request expired without an answer.
            const wasRequester = get().pairState === 'outgoing_request';
            const rejectedError = wasRequester ? 'peerDeclined' : 'requestCancelled';
            set({
              pairState: 'idle',
              incomingRequest: null,
              error: msg.reason === 'timeout' ? 'requestTimedOut' : rejectedError,
            });
            break;
          }

          case 'peer_disconnected':
            dropPair('peerDisconnected');
            break;

          case 'error': {
            logger.warn(`[Connection] Server error ${msg.code}: ${msg.message}`);
            const error = SERVER_ERROR_KEYS[msg.code] ?? 'genericError';
            const { pairState } = get();
            if (msg.code === 'NOT_PAIRED') {
              // The server no longer considers us paired: align with it.
              // Otherwise it answers a signal sent just before the pair ended, whose reason is already shown.
              if (pairState === 'paired') dropPair(error);
            } else if (pairState === 'outgoing_request' || pairState === 'incoming_request') {
              // The request failed on the server, which reset our session to idle.
              set({ pairState: 'idle', incomingRequest: null, error });
            } else {
              set({ error });
            }
            break;
          }
        }
      });

      const unsubWebrtcError = webrtcService.onError((error) => {
        if (recovery) {
          // Only this attempt is lost; the attempt timer starts the next one.
          logger.warn('[Connection] Connection attempt failed:', error);
        } else {
          abandonPair('p2pFailed');
        }
      });

      const unsubChannels = webrtcService.onChannelsClosed(() => {
        // Before the first connection, the connection state reports the failure.
        if (webrtcEverConnected) handleConnectionFailure();
      });

      const unsubState = webrtcService.onStateChange((state) => {
        set({ webrtcState: state });

        if (state === 'connected') {
          webrtcEverConnected = true;
          stopRecovery();
          set({ reconnecting: false, showReconnecting: false });
          void webrtcService.getConnectionDiagnostics().then((diag) => {
            logger.info('[Connection] WebRTC connected:', diag?.icePair);
          });
        } else if (state === 'disconnected') {
          if (!graceTimer && !recovery) {
            logger.warn(`[Connection] WebRTC disconnected, waiting ${WEBRTC_DISCONNECT_GRACE_MS}ms for recovery`);
            if (webrtcEverConnected) markReconnecting();
            graceTimer = setTimeout(() => {
              graceTimer = undefined;
              handleConnectionFailure();
            }, WEBRTC_DISCONNECT_GRACE_MS);
          }
        } else if (state === 'failed') {
          logger.error('[Connection] WebRTC connection failed');
          handleConnectionFailure();
        }
      });

      // A suspended tab loses its socket; do not make the user wait for the backoff delay on return.
      const onVisibilityChange = () => {
        if (document.visibilityState === 'visible') signalingService.reconnectNow();
      };
      document.addEventListener('visibilitychange', onVisibilityChange);

      const onOnline = () => signalingService.handleNetworkAvailable();
      window.addEventListener('online', onOnline);

      signalingService.connect();

      return () => {
        stopRecovery();
        document.removeEventListener('visibilitychange', onVisibilityChange);
        window.removeEventListener('online', onOnline);
        unsubClose();
        unsubStatus();
        unsubMsg();
        unsubWebrtcError();
        unsubChannels();
        unsubState();
      };
    },

    requestPair: (target: string) => {
      const trimmed = target.trim();
      if (!trimmed) return;
      if (!signalingService.send({ type: 'request_pair', target: trimmed })) {
        set({ error: 'signalingOffline' });
        return;
      }
      set({ pairState: 'outgoing_request', error: null });
    },

    cancelRequest: () => {
      if (get().pairState !== 'outgoing_request') return;
      // leave_pair cancels a pending request; the server notifies the target.
      signalingService.send({ type: 'leave_pair' });
      set({ pairState: 'idle' });
    },

    acceptPair: () => {
      const { incomingRequest } = get();
      if (!incomingRequest) return;
      if (!signalingService.send({ type: 'accept_pair', fromSessionId: incomingRequest.fromSessionId })) {
        set({ pairState: 'idle', incomingRequest: null, error: 'signalingOffline' });
      }
    },

    rejectPair: () => {
      const { incomingRequest } = get();
      if (!incomingRequest) return;
      // If the socket is down the server has already dropped the request.
      signalingService.send({ type: 'reject_pair', fromSessionId: incomingRequest.fromSessionId });
      set({ incomingRequest: null, pairState: 'idle' });
    },

    leavePair: () => {
      signalingService.send({ type: 'leave_pair' });
      dropPair(null);
    },

    clearError: () => set({ error: null }),
  };
});
