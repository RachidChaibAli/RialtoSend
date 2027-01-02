import type { ClientMessage, ConnectionState, ServerMessage } from '../types/signaling.types';
import { logger } from '../utils/logger';
import { aliasSession } from './aliasSession';

type MessageListener = (msg: ServerMessage) => void;
type StatusListener = (state: ConnectionState) => void;
/** Receives the WebSocket close code (1006 when the connection dropped or was refused). */
type CloseListener = (code: number) => void;

const INITIAL_RECONNECT_DELAY_MS = 1000;
const MAX_RECONNECT_DELAY_MS = 30000;
/** The server holds a pair for 60 s, so a paired client retries more often. */
const MAX_PAIRED_RECONNECT_DELAY_MS = 5000;

/** Another connection recovered this one's alias. */
const CLOSE_REPLACED = 4001;
/** The server closed an unpaired connection without activity. */
const CLOSE_IDLE = 4002;

/** Copy of a message that is safe to log: a token lets anyone take the alias or the place in the pair. */
function redactTokens(message: ServerMessage | ClientMessage): object {
  if (message.type === 'welcome') return { ...message, aliasToken: '[redacted]' };
  if (message.type === 'pair_accepted') return { ...message, pairToken: '[redacted]' };
  if (message.type === 'resume_alias' || message.type === 'resume_pair') return { ...message, token: '[redacted]' };
  return message;
}

export class SignalingService {
  private ws: WebSocket | null = null;
  private messageListeners = new Set<MessageListener>();
  private statusListeners = new Set<StatusListener>();
  private closeListeners = new Set<CloseListener>();
  private isExplicitDisconnect = false;
  private reconnectTimer: number | null = null;
  private reconnectAttempts = 0;
  private url: string;
  /** Reading the alias token, before the socket exists. */
  private isPreparing = false;
  /** Closed for being idle while hidden: reconnects only when the tab is visible. */
  private isWaitingForVisibility = false;
  /** A token was sent, so the first `welcome` carries a temporary alias. */
  private ignoreNextWelcome = false;
  /** Returns to the current pair on a new connection. Kept only in memory: a reloaded page has lost its pair. */
  private pairToken: string | null = null;
  /** `resume_pair` was sent and not answered yet. */
  private isResumingPair = false;

  constructor() {
    // Secure context only: nginx (production) and the Vite dev server (basic SSL)
    // both terminate TLS and proxy /ws to the FastAPI backend.
    this.url = `wss://${window.location.host}/ws`;
  }

  connect(): void {
    this.isExplicitDisconnect = false;
    if (this.isPreparing) return;
    if (this.ws && (this.ws.readyState === WebSocket.CONNECTING || this.ws.readyState === WebSocket.OPEN)) {
      return;
    }

    this.isWaitingForVisibility = false;
    this.isPreparing = true;
    this.emitStatus('connecting');
    void aliasSession.claim().then((token) => {
      this.isPreparing = false;
      if (!this.isExplicitDisconnect) this.open(token);
    });
  }

  /** Reconnects without waiting for the backoff delay. Does nothing unless a reconnection is pending. */
  reconnectNow(): void {
    if (!this.reconnectTimer && !this.isWaitingForVisibility) return;
    if (this.reconnectTimer) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.reconnectAttempts = 0;
    this.connect();
  }

  /** The browser reports that the network is back. A tab closed for being idle keeps waiting to be visible. */
  handleNetworkAvailable(): void {
    if (this.reconnectTimer) this.reconnectNow();
  }

  /** The pair ended: later connections must not return to it. */
  forgetPair(): void {
    this.pairToken = null;
  }

  private open(aliasToken: string | null): void {
    logger.info('[Signaling] Connecting to', this.url);
    this.ignoreNextWelcome = false;
    this.isResumingPair = false;
    this.ws = new WebSocket(this.url);

    this.ws.onopen = () => {
      this.reconnectAttempts = 0;
      logger.info('[Signaling] Connected');
      // Sent before anything else: the server accepts it only while unpaired.
      // Recovering only the alias would end a pair that the server still holds.
      if (this.pairToken) {
        this.isResumingPair = this.send({ type: 'resume_pair', token: this.pairToken });
        this.ignoreNextWelcome = this.isResumingPair;
      } else if (aliasToken) {
        this.ignoreNextWelcome = this.send({ type: 'resume_alias', token: aliasToken });
      }
      this.emitStatus('connected');
    };

    this.ws.onmessage = (event: MessageEvent<string>) => {
      let data: ServerMessage;
      try {
        data = JSON.parse(event.data) as ServerMessage;
      } catch (err) {
        logger.error('[Signaling] Failed to parse server message:', err);
        return;
      }
      logger.debug('[Signaling] Received', data.type, redactTokens(data));
      if (data.type === 'pair_accepted') {
        this.pairToken = data.pairToken;
      } else if (this.isResumingPair && data.type === 'pair_resumed') {
        this.isResumingPair = false;
      } else if (this.isResumingPair && (data.type === 'pair_resume_failed' || data.type === 'error')) {
        this.isResumingPair = false;
        this.pairToken = null;
        if (aliasToken) this.send({ type: 'resume_alias', token: aliasToken });
        data = { type: 'pair_resume_failed' };
      }
      if (data.type === 'welcome') {
        if (this.ignoreNextWelcome) {
          this.ignoreNextWelcome = false;
          return;
        }
        aliasSession.save(data.displayName, data.aliasToken);
      }
      this.messageListeners.forEach((listener) => listener(data));
    };

    this.ws.onclose = (event) => {
      const reconnecting = !this.isExplicitDisconnect;
      logger.warn('[Signaling] WebSocket closed:', {
        code: event.code,
        reason: event.reason || '(none)',
        wasClean: event.wasClean,
        reconnecting,
      });
      this.ws = null;
      if (event.code === CLOSE_REPLACED) aliasSession.discard();
      this.closeListeners.forEach((listener) => listener(event.code));
      this.emitStatus('disconnected');
      if (reconnecting && event.code === CLOSE_IDLE) {
        if (document.visibilityState === 'visible') {
          this.connect();
        } else {
          this.isWaitingForVisibility = true;
        }
      } else if (reconnecting && !this.reconnectTimer) {
        const maxDelay = this.pairToken ? MAX_PAIRED_RECONNECT_DELAY_MS : MAX_RECONNECT_DELAY_MS;
        const delay = Math.min(INITIAL_RECONNECT_DELAY_MS * 2 ** this.reconnectAttempts, maxDelay);
        this.reconnectAttempts++;
        logger.info(`[Signaling] Reconnecting in ${delay}ms (attempt ${this.reconnectAttempts})`);
        this.reconnectTimer = window.setTimeout(() => {
          this.reconnectTimer = null;
          this.connect();
        }, delay);
      }
    };

    this.ws.onerror = (event) => {
      // The close event that follows drives reconnection and the UI state.
      logger.error('[Signaling] WebSocket error:', event);
    };
  }

  /**
   * Replaces a socket that looks open but may be dead: after a change of network the browser can take
   * minutes to report it. Closed without a code, so the server holds the pair. Returns false if no socket is open.
   */
  replaceSocket(): boolean {
    const socket = this.ws;
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    logger.warn('[Signaling] Replacing a socket that does not respond');
    socket.onopen = null;
    socket.onmessage = null;
    socket.onclose = null;
    socket.onerror = null;
    socket.close();
    this.ws = null;
    this.reconnectAttempts = 0;
    this.connect();
    return true;
  }

  disconnect(): void {
    this.isExplicitDisconnect = true;
    this.isWaitingForVisibility = false;
    this.reconnectAttempts = 0;
    if (this.reconnectTimer) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }

  /**
   * Sends a message to the signaling server.
   * Returns false when the socket is not open; callers that change UI state
   * based on the message must handle that case.
   */
  send(message: ClientMessage): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      logger.warn(`[Signaling] Cannot send "${message.type}": WebSocket is not open`);
      return false;
    }
    logger.debug('[Signaling] Sending', message.type, redactTokens(message));
    this.ws.send(JSON.stringify(message));
    return true;
  }

  onMessage(listener: MessageListener): () => void {
    this.messageListeners.add(listener);
    return () => this.messageListeners.delete(listener);
  }

  onStatusChange(listener: StatusListener): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  onClose(listener: CloseListener): () => void {
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  private emitStatus(state: ConnectionState): void {
    this.statusListeners.forEach((listener) => listener(state));
  }
}

export const signalingService = new SignalingService();
