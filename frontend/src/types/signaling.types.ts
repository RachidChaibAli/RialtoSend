// Signaling message types. Keep in sync with backend/src/backend/schemas.py.

export type ServerMessageType =
  | 'welcome'
  | 'incoming_request'
  | 'pair_accepted'
  | 'pair_rejected'
  | 'pair_resumed'
  | 'pair_resume_failed'
  | 'signal'
  | 'peer_disconnected'
  | 'error';

export type SignalType = 'offer' | 'answer' | 'ice-candidate';

/** Connection attempt within the pair, counted from 1 by the initiator. Builds before recovery do not send it. */
export interface SignalAttempt {
  attempt?: number;
}

/** A signal's payload type depends on its signalType. The server relays the payload without reading it. */
export type SignalBody =
  | { signalType: 'offer' | 'answer'; payload: RTCSessionDescriptionInit & SignalAttempt }
  | { signalType: 'ice-candidate'; payload: RTCIceCandidateInit & SignalAttempt };

export type ErrorCode = 'PEER_UNAVAILABLE' | 'INVALID_STATE' | 'NOT_PAIRED' | 'INVALID_MESSAGE' | 'RATE_LIMITED';

export interface WelcomeServerMessage {
  type: 'welcome';
  sessionId: string;
  displayName: string;
  /** Recovers `displayName` on a later connection. Must never be logged. */
  aliasToken: string;
}

export interface IncomingRequestServerMessage {
  type: 'incoming_request';
  fromSessionId: string;
  fromDisplayName: string;
}

export interface PairAcceptedServerMessage {
  type: 'pair_accepted';
  peerId: string;
  peerDisplayName: string;
  initiator: boolean;
  /** Returns this client to the pair after a lost connection. Must never be logged. */
  pairToken: string;
}

/** Sent to both clients of a pair when one of them returns; `peerId` may have changed. */
export interface PairResumedServerMessage {
  type: 'pair_resumed';
  peerId: string;
  peerDisplayName: string;
}

export interface PairResumeFailedServerMessage {
  type: 'pair_resume_failed';
}

export interface PairRejectedServerMessage {
  type: 'pair_rejected';
  fromSessionId: string;
  message: string;
  /** `timeout` when the request expired without an answer; null or missing otherwise. */
  reason?: 'timeout' | null;
}

export type SignalServerMessage = {
  type: 'signal';
  fromSessionId: string;
} & SignalBody;

export interface PeerDisconnectedServerMessage {
  type: 'peer_disconnected';
  message: string;
}

export interface ErrorServerMessage {
  type: 'error';
  code: ErrorCode;
  message: string;
}

export type ServerMessage =
  | WelcomeServerMessage
  | IncomingRequestServerMessage
  | PairAcceptedServerMessage
  | PairRejectedServerMessage
  | PairResumedServerMessage
  | PairResumeFailedServerMessage
  | SignalServerMessage
  | PeerDisconnectedServerMessage
  | ErrorServerMessage;

// Client to Server Messages
export interface RequestPairClientMessage {
  type: 'request_pair';
  target: string;
}

export interface AcceptPairClientMessage {
  type: 'accept_pair';
  fromSessionId: string;
}

export interface RejectPairClientMessage {
  type: 'reject_pair';
  fromSessionId: string;
}

export type SignalClientMessage = {
  type: 'signal';
} & SignalBody;

export interface LeavePairClientMessage {
  type: 'leave_pair';
}

/** Only valid as the first message of a connection; the server answers with a second `welcome`. */
export interface ResumeAliasClientMessage {
  type: 'resume_alias';
  token: string;
}

/** Sent instead of `resume_alias` to return to a pair: a success also recovers the alias. */
export interface ResumePairClientMessage {
  type: 'resume_pair';
  token: string;
}

export type ClientMessage =
  | RequestPairClientMessage
  | AcceptPairClientMessage
  | RejectPairClientMessage
  | SignalClientMessage
  | LeavePairClientMessage
  | ResumeAliasClientMessage
  | ResumePairClientMessage;

export type ConnectionState = 'disconnected' | 'connecting' | 'connected';
export type PairState = 'idle' | 'outgoing_request' | 'incoming_request' | 'paired';
