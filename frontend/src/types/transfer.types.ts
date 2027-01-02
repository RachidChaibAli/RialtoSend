export type TransferStatus =
  | 'idle'
  | 'pending_approval'
  /** Accepted, waiting for the files before it in the batch. */
  | 'queued'
  | 'transferring'
  /** Receiver only: every byte is stored and the file is being copied to its destination. */
  | 'saving'
  | 'completed'
  | 'failed'
  | 'cancelled';

/** Version of the data channel transfer protocol (1 had no chunk header). */
export const TRANSFER_PROTOCOL_VERSION = 2;

/** Machine-readable reason carried by `file_reject` and `transfer_cancel`. */
export type TransferStopCode = 'protocol_version' | 'disk_full' | 'invalid_offer';

/** Transfer errors shown to the user; each is a key of `translations.errors`. */
export type TransferErrorKey =
  | 'protocolVersionMismatch'
  | 'exportFailed'
  | 'diskFull'
  | 'peerDiskFull'
  | 'invalidOffer'
  | 'tooManyFiles'
  | 'fileUnreadable';

export interface FileMetadata {
  id: string;
  name: string;
  size: number;
  type: string;
  lastModified: number;
  totalChunks: number;
  chunkSize: number;
}

export interface TransferOfferPayload {
  offerId: string;
  senderName: string;
  files: FileMetadata[];
  totalBytes: number;
  supportedMaxChunkSize?: number;
  /** Missing in offers from builds before the chunk header. */
  protocolVersion?: number;
}

// DataChannel Control Messages
export type ControlMessageType =
  | 'file_offer'
  | 'file_accept'
  | 'file_reject'
  | 'file_complete'
  | 'file_ack'
  | 'transfer_cancel'
  | 'transfer_resume'
  | 'transfer_resume_wait'
  | 'transfer_resume_ok';

export interface FileOfferControlMessage {
  type: 'file_offer';
  offer: TransferOfferPayload;
}

export interface FileAcceptControlMessage {
  type: 'file_accept';
  offerId: string;
  agreedChunkSize?: number;
  /** Missing in accepts from builds before the chunk header. */
  protocolVersion?: number;
}

export interface FileRejectControlMessage {
  type: 'file_reject';
  offerId: string;
  reason?: string;
  code?: TransferStopCode;
}

export interface FileCompleteControlMessage {
  type: 'file_complete';
  fileId: string;
  totalBytes?: number;
}

export interface FileAckControlMessage {
  type: 'file_ack';
  fileId: string;
  status: 'ok' | 'error';
  bytesReceived?: number;
  error?: string;
}

export interface TransferCancelControlMessage {
  type: 'transfer_cancel';
  offerId: string;
  reason?: string;
  code?: TransferStopCode;
}

/** Sender, on a new connection: asks where to continue an accepted offer. */
export interface TransferResumeControlMessage {
  type: 'transfer_resume';
  offerId: string;
}

/** Receiver: still storing a file, so the answer will take longer. Repeated until `transfer_resume_ok`. */
export interface TransferResumeWaitControlMessage {
  type: 'transfer_resume_wait';
  offerId: string;
}

/** Receiver: has every file before `fileIndex` and `offset` bytes of that one. */
export interface TransferResumeOkControlMessage {
  type: 'transfer_resume_ok';
  offerId: string;
  /** Equal to the number of files when the offer is finished. */
  fileIndex: number;
  offset: number;
  agreedChunkSize: number;
}

export type ControlMessage =
  | FileOfferControlMessage
  | FileAcceptControlMessage
  | FileRejectControlMessage
  | FileCompleteControlMessage
  | FileAckControlMessage
  | TransferCancelControlMessage
  | TransferResumeControlMessage
  | TransferResumeWaitControlMessage
  | TransferResumeOkControlMessage;

export interface TransferProgress {
  fileId: string;
  offerId: string;
  name: string;
  totalBytes: number;
  transferredBytes: number;
  percent: number;
  speedBytesPerSec: number;
  etaSeconds: number;
  status: TransferStatus;
  direction: 'upload' | 'download';
  error?: string;
  /** Set when the error must be shown to the user, translated at render time. */
  errorKey?: TransferErrorKey;
}
