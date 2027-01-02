import { create } from 'zustand';
import type { ConnectionState, ErrorCode, PairState } from '../types/signaling.types';
import type { AppTranslations } from '../i18n/translations';
import { signalingService } from '../services/signaling.service';
import { webrtcService } from '../services/webrtc.service';
import { useTransferStore } from './useTransferStore';
import { logger } from '../utils/logger';

/** Key into the `errors` translations. Stored instead of text so the UI language can change later. */
export type ConnectionErrorKey = keyof AppTranslations['errors'];

/** How long a `disconnected` WebRTC connection may take to recover before the pair is dropped. */
export const WEBRTC_DISCONNECT_GRACE_MS = 6000;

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
} as const satisfies Partial<ConnectionStore>;

export const useConnectionStore = create<ConnectionStore>((set, get) => {
  /** Tears down WebRTC, fails active transfers (keeping the history) and returns to idle, optionally showing an error. */
  const dropPair = (error: ConnectionErrorKey | null) => {
    signalingService.forgetPair();
    webrtcService.close();
    useTransferStore.getState().resetSessionTransfers(false);
    set({ ...UNPAIRED_STATE, error });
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

    init: () => {
      let disconnectGraceTimer: number | null = null;
      // Distinguishes "never connected" (no direct route) from "connection lost".
      let webrtcEverConnected = false;

      const clearGraceTimer = () => {
        if (disconnectGraceTimer) {
          window.clearTimeout(disconnectGraceTimer);
          disconnectGraceTimer = null;
        }
      };

      /** Leaves the pair on the server too, for failures detected on this side. */
      const abandonPair = (error: ConnectionErrorKey) => {
        clearGraceTimer();
        if (get().pairState !== 'paired') return;
        signalingService.send({ type: 'leave_pair' });
        dropPair(error);
      };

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
          clearGraceTimer();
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
            webrtcEverConnected = false;
            set({
              pairState: 'paired',
              peerId: msg.peerId,
              peerDisplayName: msg.peerDisplayName,
              incomingRequest: null,
              error: null,
              webrtcState: 'new',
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
            break;

          case 'pair_resume_failed':
            if (get().pairState !== 'paired') break;
            logger.warn('[Connection] The server no longer holds the pair');
            clearGraceTimer();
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
            clearGraceTimer();
            dropPair('peerDisconnected');
            break;

          case 'error': {
            logger.warn(`[Connection] Server error ${msg.code}: ${msg.message}`);
            const error = SERVER_ERROR_KEYS[msg.code] ?? 'genericError';
            const { pairState } = get();
            if (pairState === 'paired' && msg.code === 'NOT_PAIRED') {
              // The server no longer considers us paired: align with it.
              clearGraceTimer();
              dropPair(error);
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

      const unsubWebrtcError = webrtcService.onError(() => abandonPair('p2pFailed'));

      const unsubState = webrtcService.onStateChange((state) => {
        set({ webrtcState: state });

        if (state === 'connected') {
          webrtcEverConnected = true;
          clearGraceTimer();
          void webrtcService.getConnectionDiagnostics().then((diag) => {
            logger.info('[Connection] WebRTC connected:', diag?.icePair);
          });
        } else if (state === 'disconnected') {
          if (!disconnectGraceTimer) {
            logger.warn(`[Connection] WebRTC disconnected, waiting ${WEBRTC_DISCONNECT_GRACE_MS}ms for recovery`);
            disconnectGraceTimer = window.setTimeout(() => {
              disconnectGraceTimer = null;
              logger.error('[Connection] WebRTC did not recover, leaving the pair');
              abandonPair('connectionLost');
            }, WEBRTC_DISCONNECT_GRACE_MS);
          }
        } else if (state === 'failed') {
          logger.error('[Connection] WebRTC connection failed');
          abandonPair(webrtcEverConnected ? 'connectionLost' : 'p2pFailed');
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
        clearGraceTimer();
        document.removeEventListener('visibilitychange', onVisibilityChange);
        window.removeEventListener('online', onOnline);
        unsubClose();
        unsubStatus();
        unsubMsg();
        unsubWebrtcError();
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
