import { create } from 'zustand';
import {
  TRANSFER_PROTOCOL_VERSION,
  type ControlMessage,
  type FileMetadata,
  type TransferErrorKey,
  type TransferOfferPayload,
  type TransferProgress,
  type TransferResumeOkControlMessage,
  type TransferStatus,
  type TransferStopCode,
} from '../types/transfer.types';
import { webrtcService } from '../services/webrtc.service';
import { MemoryWriter, OpfsWriter, type IStorageWriter } from '../services/storageWriter';
import { CHUNK_HEADER_BYTES, decodeChunk, encodeChunk } from '../services/chunkHeader';
import { opfsClient } from '../services/opfsClient';
import { copyToTarget, downloadRetentionMs, triggerDownload, type ExportTarget } from '../services/fileExport';
import { detectStorage, requestPersistence, sweepLeftovers, type StorageMode } from '../services/storageSupport';
import { generateUUID } from '../utils/uuid';
import { MAX_FILES_PER_OFFER, checkOfferLimits } from '../services/controlMessage';
import { isDebugLoggingEnabled, logger } from '../utils/logger';

/** Receiver: how long to wait for trailing bytes after `file_complete`. */
export const TRAILING_DATA_TIMEOUT_MS = 15000;
/** Sender: how long to wait for the data channel buffer to drain before `file_complete`. */
export const BUFFER_DRAIN_TIMEOUT_MS = 15000;
/** Sender: how long to wait for `file_ack` after `file_complete`. */
export const ACK_TIMEOUT_MS = 20000;
/** How long an offer may wait to be resumed after a new connection opens. */
export const RESUME_TIMEOUT_MS = 10000;
/** Receiver: how often it reports that it is still storing a file before answering `transfer_resume`. */
export const RESUME_WAIT_INTERVAL_MS = 3000;
const UI_UPDATE_INTERVAL_MS = 250;

/** Reads a Blob slice into an ArrayBuffer, in browsers and in the test environment. */
async function readBlobAsArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === 'function') {
    return await blob.arrayBuffer();
  }
  return await new Response(blob).arrayBuffer();
}

/** Resolves to the error instead of rejecting: a chunk is read ahead, before anything awaits it. */
function readChunk(file: File, start: number, size: number): Promise<ArrayBuffer | Error> {
  return readBlobAsArrayBuffer(file.slice(start, start + size)).catch((err: unknown) =>
    err instanceof Error ? err : new Error('The file could not be read', { cause: err })
  );
}

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

/** The disk (or the browser's real storage limit) is full. */
function isDiskFull(err: unknown): boolean {
  return err instanceof Error && err.name === 'QuotaExceededError';
}

/** What the user sees when the peer stops a transfer with a code. */
function stopCodeErrorKey(code: TransferStopCode | undefined): TransferErrorKey | undefined {
  if (code === 'protocol_version') return 'protocolVersionMismatch';
  if (code === 'disk_full') return 'peerDiskFull';
  if (code === 'invalid_offer') return 'invalidOffer';
  return undefined;
}

const ACTIVE_STATUSES: readonly TransferStatus[] = ['pending_approval', 'queued', 'transferring'];

/** Where the receiver puts the files of an accepted offer, chosen in the offer prompt. */
export type ReceiveDestination =
  | { kind: 'none' }
  | { kind: 'file'; handle: FileSystemFileHandle }
  | { kind: 'folder'; handle: FileSystemDirectoryHandle }
  | { kind: 'perFile'; handles: FileSystemFileHandle[] };

/** How the pending offer would be stored; null while it is being checked. */
export interface OfferStorage {
  mode: StorageMode;
}

interface TransferStore {
  pendingOffer: TransferOfferPayload | null;
  offerStorage: OfferStorage | null;
  transfers: Record<string, TransferProgress>;
  isSending: boolean;
  /** An offer error with no file rows to show it on: an invalid incoming offer or a refused selection. */
  notice: TransferErrorKey | null;

  // Actions
  initTransferEvents: () => () => void;
  sendOffer: (files: File[], senderName?: string) => Promise<void>;
  /** Throws if the storage cannot be prepared; the offer stays pending. */
  acceptOffer: (offerId: string, destination?: ReceiveDestination) => Promise<void>;
  rejectOffer: (offerId: string, reason?: string) => void;
  cancelTransfer: (fileId: string) => void;
  /** The direct connection was lost: active offers wait until the channels open again. */
  pauseTransfers: () => void;
  clearFinished: () => void;
  resetSessionTransfers: (clearAll?: boolean) => void;
  clearNotice: () => void;
}

type SetState = (fn: (state: TransferStore) => Partial<TransferStore>) => void;

/** Why an offer stopped, told to a peer that asks about it later. */
interface StopInfo {
  reason: string;
  code?: TransferStopCode;
}

/** The connection was lost and its channels have not opened again. */
let isPaused = false;
/** Counts lost connections, to notice one that happened during an await. */
let pauseCount = 0;

// --- Sender state -----------------------------------------------------------

interface OutgoingOffer {
  offerId: string;
  files: File[];
  metadata: FileMetadata[];
  /** Sent again if the connection is lost before the acceptance arrives. */
  payload: TransferOfferPayload;
  accepted: boolean;
  /** File being sent. */
  index: number;
  /** Stops the send loop, which belongs to one connection. */
  run: AbortController;
  /** Set while waiting for the answer to `transfer_resume`. */
  resumeTimer?: ReturnType<typeof setTimeout>;
}

/** The offer this side is sending. */
let outgoingOffer: OutgoingOffer | null = null;
/** Offers this side stopped in the current pair. Their `transfer_cancel` may have been lost with a connection. */
const stoppedOutgoing = new Map<string, StopInfo>();

/** Forgets the outgoing offer and stops its send loop. */
function endOutgoingOffer(set: SetState): void {
  if (!outgoingOffer) return;
  outgoingOffer.run.abort();
  clearTimeout(outgoingOffer.resumeTimer);
  outgoingOffer = null;
  set(() => ({ isSending: false }));
}

/** Tells the receiver that this side stopped an offer, now and again after a lost connection. */
function cancelOutgoing(offerId: string, info: StopInfo): void {
  stoppedOutgoing.set(offerId, info);
  webrtcService.sendControl({ type: 'transfer_cancel', offerId, ...info });
}

/** Fails the file being sent and ends its batch on both sides. */
function failOutgoing(set: SetState, offer: OutgoingOffer, error: string, errorKey?: TransferErrorKey): void {
  const file = offer.metadata[offer.index];
  logger.error(`[Transfer] Sending "${file?.name}" failed: ${error}`);
  cancelOutgoing(offer.offerId, { reason: error });
  if (file) failFileAndBatch(set, offer.offerId, file.id, error, errorKey);
  endOutgoingOffer(set);
}

// --- Receiver state ---------------------------------------------------------

interface IncomingOffer {
  offerId: string;
  files: FileMetadata[];
  index: number;
  /** Local OPFS directory name; never derived from peer data. */
  storageId: string;
  mode: StorageMode;
  destination: ReceiveDestination;
  /** The connection was lost and the sender has not asked to continue yet. */
  awaitingResume: boolean;
}

/** How an offer received in the current pair ended; the sender may ask after a lost connection. */
type IncomingOutcome =
  | { kind: 'finished'; fileCount: number }
  | ({ kind: 'rejected' } & StopInfo)
  | ({ kind: 'stopped' } & StopInfo);

const incomingOutcomes = new Map<string, IncomingOutcome>();
let incomingOffer: IncomingOffer | null = null;
let activeWriter: IStorageWriter | null = null;
let receivedBytesCurrentFile = 0;
let pendingComplete: { fileId: string; totalBytes: number } | null = null;
let trailingTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
let resumeRequestTimer: ReturnType<typeof setTimeout> | null = null;
/** Set while a complete file is being stored. */
let finalizing: Promise<void> | null = null;
/** When, and from which byte, the current file started or resumed: the base of its speed. */
let receiverStartTime = 0;
let receiverStartBytes = 0;
let lastUiUpdateTime = 0;
let lastDiagLogTime = 0;

function currentReceivingFile(): FileMetadata | null {
  if (!incomingOffer) return null;
  return incomingOffer.files[incomingOffer.index] ?? null;
}

function clearTrailingTimer(): void {
  if (trailingTimeoutTimer) {
    clearTimeout(trailingTimeoutTimer);
    trailingTimeoutTimer = null;
  }
}

function clearResumeRequestTimer(): void {
  if (resumeRequestTimer) {
    clearTimeout(resumeRequestTimer);
    resumeRequestTimer = null;
  }
}

/** Stops receiving: aborts the writer and forgets the incoming offer, except how it ended. */
async function resetReceiver(abortReason: string, code?: TransferStopCode): Promise<void> {
  clearTrailingTimer();
  clearResumeRequestTimer();
  if (incomingOffer) {
    incomingOutcomes.set(incomingOffer.offerId, { kind: 'stopped', reason: abortReason, code });
  }
  pendingComplete = null;
  receivedBytesCurrentFile = 0;
  incomingOffer = null;
  const writer = activeWriter;
  activeWriter = null;
  if (writer) {
    try {
      await writer.abort(abortReason);
    } catch (err) {
      logger.warn('[Transfer] Failed to abort storage writer:', err);
    }
  }
}

function createWriter(offer: IncomingOffer, index: number): IStorageWriter {
  const file = offer.files[index];
  return offer.mode === 'opfs' ? new OpfsWriter(`${offer.storageId}/${index}`) : new MemoryWriter(file);
}

function exportTargetFor(destination: ReceiveDestination, index: number): ExportTarget {
  switch (destination.kind) {
    case 'file':
      return index === 0 ? { kind: 'file', handle: destination.handle } : { kind: 'download' };
    case 'folder':
      return { kind: 'folder', handle: destination.handle };
    case 'perFile': {
      const handle = destination.handles[index];
      return handle ? { kind: 'file', handle } : { kind: 'download' };
    }
    case 'none':
      return { kind: 'download' };
  }
}

function startReceivingFile(file: FileMetadata, writer: IStorageWriter): void {
  activeWriter = writer;
  receivedBytesCurrentFile = 0;
  pendingComplete = null;
  receiverStartTime = performance.now();
  receiverStartBytes = 0;
  lastUiUpdateTime = receiverStartTime;
  logger.debug(`[Transfer] Receiving "${file.name}" (${file.size} bytes)`);
}

// --- State helpers ----------------------------------------------------------

function patchTransfer(set: SetState, fileId: string, patch: Partial<TransferProgress>): void {
  set((state) => {
    const current = state.transfers[fileId];
    if (!current) return {};
    return { transfers: { ...state.transfers, [fileId]: { ...current, ...patch } } };
  });
}

/** Applies `patch` to every still-active transfer of an offer. */
function patchActiveOfferTransfers(set: SetState, offerId: string, patch: Partial<TransferProgress>): void {
  set((state) => {
    const updated = { ...state.transfers };
    let changed = false;
    for (const [id, transfer] of Object.entries(updated)) {
      if (transfer.offerId === offerId && ACTIVE_STATUSES.includes(transfer.status)) {
        updated[id] = { ...transfer, ...patch };
        changed = true;
      }
    }
    return changed ? { transfers: updated } : {};
  });
}

/** One list row per file of an offer. */
function offerRows(
  offerId: string,
  files: readonly FileMetadata[],
  direction: TransferProgress['direction'],
  patch: Partial<TransferProgress> = {}
): Record<string, TransferProgress> {
  const rows: Record<string, TransferProgress> = {};
  for (const m of files) {
    rows[m.id] = {
      fileId: m.id,
      offerId,
      name: m.name,
      totalBytes: m.size,
      transferredBytes: 0,
      percent: 0,
      speedBytesPerSec: 0,
      etaSeconds: 0,
      status: 'pending_approval',
      direction,
      ...patch,
    };
  }
  return rows;
}

/** Marks one file failed and the rest of its offer cancelled: a failure ends the batch. */
function failFileAndBatch(set: SetState, offerId: string, fileId: string, error: string, errorKey?: TransferErrorKey): void {
  patchTransfer(set, fileId, { status: 'failed', error, errorKey, speedBytesPerSec: 0, etaSeconds: 0 });
  patchActiveOfferTransfers(set, offerId, { status: 'cancelled', error });
}

function percentOf(transferred: number, total: number): number {
  return total > 0 ? Math.min(100, Math.round((transferred / total) * 100)) : 100;
}

/** Speed is measured from `startTime`, when the file had `startBytes`. */
function progressPatch(
  transferred: number,
  total: number,
  startTime: number,
  startBytes: number,
  now: number
): Partial<TransferProgress> {
  const elapsedSec = Math.max(0.1, (now - startTime) / 1000);
  const avgSpeed = (transferred - startBytes) / elapsedSec;
  const remaining = Math.max(0, total - transferred);
  return {
    transferredBytes: transferred,
    percent: percentOf(transferred, total),
    speedBytesPerSec: avgSpeed,
    etaSeconds: avgSpeed > 0 ? Math.ceil(remaining / avgSpeed) : 0,
  };
}

// --- Export of stored files --------------------------------------------------

interface ExportItem {
  fileId: string;
  key: string;
  name: string;
  size: number;
  target: ExportTarget;
}

/** Exports run one at a time, after the file is acknowledged, while later files keep arriving. */
let exportQueue: Promise<void> = Promise.resolve();

function removeStoredFile(key: string): void {
  opfsClient.remove(key).catch((err: unknown) => logger.error(`[Transfer] Could not delete stored file ${key}:`, err));
}

async function exportStoredFile(set: SetState, item: ExportItem): Promise<void> {
  let file: File;
  try {
    file = await opfsClient.getFile(item.key);
  } catch (err) {
    const error = `Stored file is missing: ${errorMessage(err, 'storage error')}`;
    logger.error(`[Transfer] ${error} ("${item.name}")`);
    patchTransfer(set, item.fileId, { status: 'failed', error });
    return;
  }

  let errorKey: TransferErrorKey | undefined;
  if (item.target.kind !== 'download') {
    try {
      await copyToTarget(file, item.name, item.target);
      removeStoredFile(item.key);
      patchTransfer(set, item.fileId, { status: 'completed' });
      return;
    } catch (err) {
      // The file is fully received: deliver it as a download instead of losing it.
      logger.error(`[Transfer] Could not save "${item.name}" to the chosen destination:`, err);
      errorKey = 'exportFailed';
    }
  }

  const url = triggerDownload(file, item.name);
  patchTransfer(set, item.fileId, { status: 'completed', errorKey });
  setTimeout(() => {
    URL.revokeObjectURL(url);
    removeStoredFile(item.key);
  }, downloadRetentionMs(item.size));
}

function enqueueExport(set: SetState, item: ExportItem): void {
  exportQueue = exportQueue.then(() => exportStoredFile(set, item));
}

// --- Receiver flow ----------------------------------------------------------

/**
 * Finalizes the current file once `file_complete` arrived and all its bytes were
 * received; otherwise starts the trailing-data timeout.
 */
async function checkAndFinalizeReceiverFile(set: SetState): Promise<void> {
  const file = currentReceivingFile();
  const offer = incomingOffer;
  if (!file || !offer || !pendingComplete || pendingComplete.fileId !== file.id) return;

  const expectedBytes = pendingComplete.totalBytes;

  if (receivedBytesCurrentFile < expectedBytes) {
    if (!trailingTimeoutTimer) {
      trailingTimeoutTimer = setTimeout(() => {
        trailingTimeoutTimer = null;
        // Every byte arrived: a write is still pending and finalizes the file when it completes.
        if (receivedBytesCurrentFile >= expectedBytes) return;
        const error = `Incomplete transfer: received ${receivedBytesCurrentFile} of ${expectedBytes} bytes`;
        logger.error(`[Transfer] ${error} for "${file.name}"`);
        webrtcService.sendControl({ type: 'file_ack', fileId: file.id, status: 'error', error });
        failFileAndBatch(set, offer.offerId, file.id, error);
        void resetReceiver(error);
      }, TRAILING_DATA_TIMEOUT_MS);
    }
    return;
  }

  clearTrailingTimer();
  pendingComplete = null;
  finalizing = storeReceivedFile(set, offer, file, expectedBytes);
  try {
    await finalizing;
  } finally {
    finalizing = null;
  }
}

/** Completes the current file, acknowledges it and prepares the next one. */
async function storeReceivedFile(
  set: SetState,
  offer: IncomingOffer,
  file: FileMetadata,
  expectedBytes: number
): Promise<void> {
  const writer = activeWriter;
  activeWriter = null;
  try {
    if (writer) await writer.complete();
  } catch (err) {
    const error = `Failed to save file: ${errorMessage(err, 'storage error')}`;
    logger.error(`[Transfer] ${error} ("${file.name}")`);
    if (isDiskFull(err)) {
      webrtcService.sendControl({ type: 'transfer_cancel', offerId: offer.offerId, reason: error, code: 'disk_full' });
    } else {
      webrtcService.sendControl({ type: 'file_ack', fileId: file.id, status: 'error', error });
    }
    failFileAndBatch(set, offer.offerId, file.id, error, isDiskFull(err) ? 'diskFull' : undefined);
    // The writer is no longer active, so resetReceiver does not delete its data.
    if (writer) {
      await writer.abort().catch((cleanupErr: unknown) => logger.warn('[Transfer] Could not delete the failed file:', cleanupErr));
    }
    if (incomingOffer === offer) await resetReceiver(error, isDiskFull(err) ? 'disk_full' : undefined);
    return;
  }

  // Acknowledge once the bytes are stored: exporting can take longer than the sender's ack timeout.
  webrtcService.sendControl({
    type: 'file_ack',
    fileId: file.id,
    status: 'ok',
    bytesReceived: expectedBytes,
  });
  const stored = writer instanceof OpfsWriter;
  patchTransfer(set, file.id, {
    status: stored ? 'saving' : 'completed',
    transferredBytes: expectedBytes,
    percent: 100,
    speedBytesPerSec: 0,
    etaSeconds: 0,
  });
  if (stored) {
    enqueueExport(set, {
      fileId: file.id,
      key: writer.key,
      name: file.name,
      size: expectedBytes,
      target: exportTargetFor(offer.destination, offer.index),
    });
  }

  // The offer may have been cancelled while this file was being stored.
  if (incomingOffer !== offer) return;
  offer.index++;
  const next = currentReceivingFile();
  if (next) {
    startReceivingFile(next, createWriter(offer, offer.index));
  } else {
    incomingOutcomes.set(offer.offerId, { kind: 'finished', fileCount: offer.files.length });
    clearResumeRequestTimer();
    incomingOffer = null;
    receivedBytesCurrentFile = 0;
  }
}

/** Receiver, after a new connection opens: the sender must ask to continue the offer. */
function startResumeRequestTimer(set: SetState, offer: IncomingOffer): void {
  clearResumeRequestTimer();
  resumeRequestTimer = setTimeout(() => {
    resumeRequestTimer = null;
    void (async () => {
      // A file being stored is complete: let it finish before ending the rest.
      const pauses = pauseCount;
      if (finalizing) await finalizing;
      if (incomingOffer !== offer || !offer.awaitingResume || pauses !== pauseCount) return;
      const error = 'The sender did not resume the transfer';
      logger.error(`[Transfer] ${error}`);
      webrtcService.sendControl({ type: 'transfer_cancel', offerId: offer.offerId, reason: error });
      failFileAndBatch(set, offer.offerId, offer.files[offer.index].id, error);
      await resetReceiver(error);
    })();
  }, RESUME_TIMEOUT_MS);
}

/** The sender is continuing the offer on this connection. */
function settleResumeRequest(offer: IncomingOffer): void {
  clearResumeRequestTimer();
  offer.awaitingResume = false;
  receiverStartTime = performance.now();
  receiverStartBytes = receivedBytesCurrentFile;
}

/** Where the sender must continue an offer, or null if this side is not receiving it. */
function receiverPosition(offerId: string): { fileIndex: number; offset: number } | null {
  if (incomingOffer?.offerId === offerId) {
    return { fileIndex: incomingOffer.index, offset: receivedBytesCurrentFile };
  }
  const outcome = incomingOutcomes.get(offerId);
  return outcome?.kind === 'finished' ? { fileIndex: outcome.fileCount, offset: 0 } : null;
}

async function answerResume(offerId: string): Promise<void> {
  const pauses = pauseCount;
  if (incomingOffer?.offerId === offerId) settleResumeRequest(incomingOffer);
  if (finalizing && incomingOffer?.offerId === offerId) {
    const sendWait = () => webrtcService.sendControl({ type: 'transfer_resume_wait', offerId });
    sendWait();
    const waitTimer = setInterval(sendWait, RESUME_WAIT_INTERVAL_MS);
    try {
      await finalizing;
    } finally {
      clearInterval(waitTimer);
    }
    // The connection was lost again: the sender will ask on the next one.
    if (pauses !== pauseCount) return;
  }

  const position = receiverPosition(offerId);
  if (!position) {
    const outcome = incomingOutcomes.get(offerId);
    const info: StopInfo =
      outcome && outcome.kind !== 'finished'
        ? { reason: outcome.reason, code: outcome.code }
        : { reason: 'Unknown transfer' };
    webrtcService.sendControl({ type: 'transfer_cancel', offerId, ...info });
    return;
  }
  logger.info(`[Transfer] Resuming offer ${offerId} at file ${position.fileIndex}, byte ${position.offset}`);
  webrtcService.sendControl({
    type: 'transfer_resume_ok',
    offerId,
    ...position,
    agreedChunkSize: webrtcService.getMaxChunkSize(),
  });
}

async function handleIncomingChunk(set: SetState, chunk: ArrayBuffer): Promise<void> {
  const file = currentReceivingFile();
  const offer = incomingOffer;
  const writer = activeWriter;
  if (!file || !offer || !writer) return;

  const decoded = decodeChunk(chunk);
  if (!decoded || decoded.fileIndex !== offer.index || decoded.offset !== receivedBytesCurrentFile) {
    const error = decoded
      ? `Unexpected chunk: file ${decoded.fileIndex} at byte ${decoded.offset}, expected file ${offer.index} at byte ${receivedBytesCurrentFile}`
      : `Malformed chunk of ${chunk.byteLength} bytes`;
    logger.error(`[Transfer] ${error} ("${file.name}")`);
    webrtcService.sendControl({ type: 'transfer_cancel', offerId: offer.offerId, reason: error });
    failFileAndBatch(set, offer.offerId, file.id, error);
    await resetReceiver(error);
    return;
  }

  // Count on arrival, not after the write: a slow disk must not delay the count
  // past the trailing-data timeout. complete() still waits for the queued data.
  const offset = receivedBytesCurrentFile;
  const isFirstChunk = offset === 0;
  receivedBytesCurrentFile += decoded.payload.byteLength;

  const now = performance.now();
  if (isFirstChunk || now - lastUiUpdateTime >= UI_UPDATE_INTERVAL_MS || receivedBytesCurrentFile >= file.size) {
    lastUiUpdateTime = now;
    patchTransfer(set, file.id, {
      status: 'transferring',
      ...progressPatch(receivedBytesCurrentFile, file.size, receiverStartTime, receiverStartBytes, now),
    });
  }

  if (isDebugLoggingEnabled && now - lastDiagLogTime >= 1000) {
    lastDiagLogTime = now;
    const received = receivedBytesCurrentFile;
    void webrtcService.getConnectionDiagnostics().then((diag) => {
      logger.debug(
        `[Transfer] ${received}/${file.size} bytes, RTT ${diag?.icePair?.currentRoundTripTime ?? 'n/a'}s, ` +
          `lost ${diag?.icePair?.packetsLost ?? 0}, ${diag?.icePair?.local ?? '?'} <-> ${diag?.icePair?.remote ?? '?'}`
      );
    });
  }

  try {
    await writer.writeChunk(offset, decoded.payload);
  } catch (err) {
    const error = `Failed to write data: ${errorMessage(err, 'storage error')}`;
    logger.error(`[Transfer] ${error} ("${file.name}")`);
    // Tell the sender to stop; it has no other way to learn about the failure.
    const diskFull = isDiskFull(err);
    webrtcService.sendControl({
      type: 'transfer_cancel',
      offerId: offer.offerId,
      reason: error,
      ...(diskFull ? { code: 'disk_full' as const } : {}),
    });
    failFileAndBatch(set, offer.offerId, file.id, error, diskFull ? 'diskFull' : undefined);
    await resetReceiver(error, diskFull ? 'disk_full' : undefined);
    return;
  }

  // The offer may have been cancelled while the write was pending.
  if (incomingOffer !== offer || currentReceivingFile() !== file) return;

  await checkAndFinalizeReceiverFile(set);
}

// --- Sender flow ------------------------------------------------------------

/** Waits for the receiver's answer about a file. Aborting `signal` ends the wait, and its time limit. */
function waitForAck(fileId: string, signal: AbortSignal): Promise<{ ok: true } | { ok: false; error: string }> {
  return new Promise((resolve) => {
    const finish = (result: { ok: true } | { ok: false; error: string }) => {
      clearTimeout(timer);
      unsubscribe();
      signal.removeEventListener('abort', onAbort);
      resolve(result);
    };
    const onAbort = () => finish({ ok: false, error: 'Interrupted' });
    const timer = setTimeout(
      () => finish({ ok: false, error: 'Timeout waiting for receiver acknowledgment' }),
      ACK_TIMEOUT_MS
    );
    const unsubscribe = webrtcService.onControlMessage((msg) => {
      if (msg.type === 'file_ack' && msg.fileId === fileId) {
        finish(msg.status === 'ok' ? { ok: true } : { ok: false, error: msg.error || 'Receiver reported a failure' });
      }
    });
    signal.addEventListener('abort', onAbort);
  });
}

function markFileSent(set: SetState, file: FileMetadata): void {
  patchTransfer(set, file.id, {
    status: 'completed',
    transferredBytes: file.size,
    percent: 100,
    speedBytesPerSec: 0,
    etaSeconds: 0,
  });
}

/**
 * Sends the current file of the offer from `startOffset`. Returns false when the send loop must stop:
 * the offer ended, or the connection was lost and a new loop will continue from the receiver's position.
 */
async function sendFile(set: SetState, offer: OutgoingOffer, startOffset: number, chunkSize: number): Promise<boolean> {
  const { index } = offer;
  const { signal } = offer.run;
  const file = offer.files[index];
  const meta = offer.metadata[index];
  // Each message carries the header, so the payload is smaller than the agreed chunk size.
  const payloadSize = chunkSize - CHUNK_HEADER_BYTES;
  patchTransfer(set, meta.id, {
    status: 'transferring',
    transferredBytes: startOffset,
    percent: startOffset > 0 ? percentOf(startOffset, file.size) : 0,
  });

  /** A send error on a lost connection is an interruption: the recovery, or the end of the pair, decides what follows. */
  const failUnlessInterrupted = (err: unknown, fallback: string) => {
    if (signal.aborted || !webrtcService.isDataChannelReady()) return;
    failOutgoing(set, offer, errorMessage(err, fallback));
  };

  let transferred = startOffset;
  const startTime = performance.now();
  let lastUiUpdate = startTime;

  // Read one chunk ahead so disk reads overlap with sending.
  let nextRead = transferred < file.size ? readChunk(file, transferred, payloadSize) : null;

  while (nextRead) {
    const buffer = await nextRead;
    if (signal.aborted) return false;
    if (buffer instanceof Error) {
      failOutgoing(set, offer, `Failed to read the file: ${errorMessage(buffer, 'read error')}`, 'fileUnreadable');
      return false;
    }

    const nextStart = transferred + buffer.byteLength;
    nextRead = nextStart < file.size ? readChunk(file, nextStart, payloadSize) : null;

    try {
      await webrtcService.sendChunk(encodeChunk(index, transferred, buffer));
    } catch (err) {
      failUnlessInterrupted(err, 'Send error');
      return false;
    }
    if (signal.aborted) return false;
    transferred = nextStart;

    const now = performance.now();
    if (now - lastUiUpdate >= UI_UPDATE_INTERVAL_MS || transferred >= file.size) {
      lastUiUpdate = now;
      patchTransfer(set, meta.id, progressPatch(transferred, file.size, startTime, startOffset, now));
    }
  }

  try {
    await webrtcService.waitForBufferedAmountZero(BUFFER_DRAIN_TIMEOUT_MS);
  } catch (err) {
    failUnlessInterrupted(err, 'Data channel did not drain');
    return false;
  }
  if (signal.aborted) return false;

  const ack = waitForAck(meta.id, signal);
  webrtcService.sendControl({ type: 'file_complete', fileId: meta.id, totalBytes: file.size });
  const result = await ack;
  if (signal.aborted) return false;

  if (!result.ok) {
    // On timeout the receiver may still be waiting: failing the offer tells it to stop.
    failOutgoing(set, offer, result.error);
    return false;
  }

  markFileSent(set, meta);
  return true;
}

/** Sends the offer's files from a position, on the current connection. */
async function startSendingFiles(
  set: SetState,
  offer: OutgoingOffer,
  agreedChunkSize?: number,
  position = { fileIndex: 0, offset: 0 }
): Promise<void> {
  const run = new AbortController();
  offer.run = run;
  offer.index = position.fileIndex;

  const chunkSize = Math.min(agreedChunkSize || webrtcService.getMaxChunkSize(), webrtcService.getMaxChunkSize());
  if (chunkSize <= CHUNK_HEADER_BYTES) {
    // No room for a payload: the send loop would never advance.
    failOutgoing(set, offer, `Agreed chunk size ${chunkSize} is too small`);
    return;
  }
  patchActiveOfferTransfers(set, offer.offerId, { status: 'queued' });
  let { offset } = position;
  while (offer.index < offer.files.length) {
    if (!(await sendFile(set, offer, offset, chunkSize)) || run.signal.aborted) return;
    offer.index++;
    offset = 0;
  }
  endOutgoingOffer(set);
}

/** Sender, on a new connection: asks the receiver where to continue. */
function requestResume(set: SetState, offer: OutgoingOffer): void {
  webrtcService.sendControl({ type: 'transfer_resume', offerId: offer.offerId });
  extendResumeWait(set, offer);
}

function extendResumeWait(set: SetState, offer: OutgoingOffer): void {
  clearTimeout(offer.resumeTimer);
  offer.resumeTimer = setTimeout(
    () => failOutgoing(set, offer, 'The receiver did not answer the request to resume'),
    RESUME_TIMEOUT_MS
  );
}

function resumeSending(set: SetState, offer: OutgoingOffer, answer: TransferResumeOkControlMessage): void {
  clearTimeout(offer.resumeTimer);
  offer.resumeTimer = undefined;
  const { fileIndex, offset, agreedChunkSize } = answer;
  const maxOffset = offer.files[fileIndex]?.size ?? 0;
  if (fileIndex > offer.files.length || offset > maxOffset) {
    failOutgoing(set, offer, `Invalid resume position: file ${fileIndex}, byte ${offset}`);
    return;
  }
  // The receiver has stored every file before its position, even if the acknowledgment was lost.
  for (const file of offer.metadata.slice(0, fileIndex)) markFileSent(set, file);
  void startSendingFiles(set, offer, agreedChunkSize, { fileIndex, offset });
}

// --- Store ------------------------------------------------------------------

/** Deletes leftovers of closed tabs once per page load. */
let leftoversSwept = false;

const VERSION_MISMATCH_REASON = 'Transfer protocol version mismatch';
const INVALID_OFFER_REASON = 'Offer outside the offer limits';

export const useTransferStore = create<TransferStore>((set, get) => {
  /** Local side of a cancellation, whichever side started it. */
  const cancelOfferLocally = async (offerId: string, reason: string, errorKey?: TransferErrorKey) => {
    if (get().pendingOffer?.offerId === offerId) {
      set({ pendingOffer: null, offerStorage: null });
    }
    if (outgoingOffer?.offerId === offerId) endOutgoingOffer(set);
    if (incomingOffer?.offerId === offerId) {
      await resetReceiver(reason);
    }
    patchActiveOfferTransfers(set, offerId, {
      status: errorKey ? 'failed' : 'cancelled',
      error: reason,
      errorKey,
      speedBytesPerSec: 0,
      etaSeconds: 0,
    });
  };

  /** Decides where the pending offer would be stored, for the prompt. */
  const evaluateOfferStorage = async (offer: TransferOfferPayload): Promise<OfferStorage> => {
    const storage = { mode: await detectStorage() };
    if (get().pendingOffer?.offerId === offer.offerId) {
      set({ offerStorage: storage });
    }
    return storage;
  };

  const sendAccept = (offerId: string, senderMax?: number): boolean => {
    const localMax = webrtcService.getMaxChunkSize();
    return webrtcService.sendControl({
      type: 'file_accept',
      offerId,
      agreedChunkSize: Math.min(localMax, senderMax || localMax),
      protocolVersion: TRANSFER_PROTOCOL_VERSION,
    });
  };

  const sendReject = (offerId: string, info: StopInfo) => {
    incomingOutcomes.set(offerId, { kind: 'rejected', ...info });
    webrtcService.sendControl({ type: 'file_reject', offerId, ...info });
  };

  /**
   * Handles an offer that the sender repeats because it got no answer before the connection was lost.
   * Returns false if the offer is new.
   */
  const repeatOfferAnswer = (offer: TransferOfferPayload): boolean => {
    const { offerId } = offer;
    if (get().pendingOffer?.offerId === offerId) return true;
    if (incomingOffer?.offerId === offerId) {
      settleResumeRequest(incomingOffer);
      sendAccept(offerId, offer.supportedMaxChunkSize);
      return true;
    }
    const outcome = incomingOutcomes.get(offerId);
    if (!outcome) return false;
    if (outcome.kind === 'finished') {
      logger.warn(`[Transfer] Ignored a repeated offer that is already finished: ${offerId}`);
    } else {
      const { reason, code } = outcome;
      webrtcService.sendControl({ type: outcome.kind === 'rejected' ? 'file_reject' : 'transfer_cancel', offerId, reason, code });
    }
    return true;
  };

  /** A new connection replaced a lost one: settles with the peer every offer that the loss left open. */
  const handleChannelsOpen = () => {
    if (!isPaused) return;
    isPaused = false;
    for (const [offerId, info] of stoppedOutgoing) {
      webrtcService.sendControl({ type: 'transfer_cancel', offerId, ...info });
    }
    if (outgoingOffer?.accepted) {
      requestResume(set, outgoingOffer);
    } else if (outgoingOffer) {
      const offer = { ...outgoingOffer.payload, supportedMaxChunkSize: webrtcService.getMaxChunkSize() };
      webrtcService.sendControl({ type: 'file_offer', offer });
    }
    if (incomingOffer?.awaitingResume) startResumeRequestTimer(set, incomingOffer);
  };

  /** Rejects an offer from a build with another protocol version, and shows why. */
  const rejectIncompatibleOffer = (offer: TransferOfferPayload) => {
    logger.warn(`[Transfer] Offer ${offer.offerId} uses protocol version ${offer.protocolVersion ?? 1}, expected ${TRANSFER_PROTOCOL_VERSION}`);
    sendReject(offer.offerId, { reason: VERSION_MISMATCH_REASON, code: 'protocol_version' });
    const rows = offerRows(offer.offerId, offer.files, 'download', {
      status: 'failed',
      error: VERSION_MISMATCH_REASON,
      errorKey: 'protocolVersionMismatch',
    });
    set((state) => ({ transfers: { ...state.transfers, ...rows } }));
  };

  const handleControlMessage = async (msg: ControlMessage) => {
    switch (msg.type) {
      case 'file_offer':
        logger.debug('[Transfer] Offer received:', msg.offer.offerId, msg.offer.files.length, 'files');
        if (repeatOfferAnswer(msg.offer)) break;
        if (!checkOfferLimits(msg.offer)) {
          // No rows: the offer may list too many files to show.
          logger.warn(`[Transfer] Rejected offer ${msg.offer.offerId}: outside the offer limits`);
          sendReject(msg.offer.offerId, { reason: INVALID_OFFER_REASON, code: 'invalid_offer' });
          set({ notice: 'invalidOffer' });
          break;
        }
        if (msg.offer.protocolVersion !== TRANSFER_PROTOCOL_VERSION) {
          rejectIncompatibleOffer(msg.offer);
          break;
        }
        set({ pendingOffer: msg.offer, offerStorage: null, notice: null });
        void evaluateOfferStorage(msg.offer);
        break;

      case 'file_accept':
        // A receiver that got the offer twice also accepts it twice.
        if (outgoingOffer?.offerId !== msg.offerId || outgoingOffer.accepted) break;
        if (msg.protocolVersion !== TRANSFER_PROTOCOL_VERSION) {
          // An older receiver would write the chunk headers into the file: send nothing.
          logger.warn(`[Transfer] Receiver uses protocol version ${msg.protocolVersion ?? 1}, expected ${TRANSFER_PROTOCOL_VERSION}`);
          cancelOutgoing(msg.offerId, { reason: VERSION_MISMATCH_REASON, code: 'protocol_version' });
          await cancelOfferLocally(msg.offerId, VERSION_MISMATCH_REASON, 'protocolVersionMismatch');
          break;
        }
        outgoingOffer.accepted = true;
        void startSendingFiles(set, outgoingOffer, msg.agreedChunkSize);
        break;

      case 'file_reject': {
        if (outgoingOffer?.offerId === msg.offerId) endOutgoingOffer(set);
        const errorKey = stopCodeErrorKey(msg.code);
        patchActiveOfferTransfers(set, msg.offerId, {
          status: errorKey ? 'failed' : 'cancelled',
          error: msg.reason || 'Rejected by peer',
          errorKey,
        });
        break;
      }

      case 'file_complete': {
        const file = currentReceivingFile();
        if (!file || file.id !== msg.fileId) return;
        pendingComplete = { fileId: msg.fileId, totalBytes: msg.totalBytes ?? file.size };
        await checkAndFinalizeReceiverFile(set);
        break;
      }

      case 'file_ack':
        // Handled by the sender's per-file waitForAck.
        break;

      case 'transfer_cancel':
        logger.info('[Transfer] Peer cancelled offer', msg.offerId, msg.reason);
        await cancelOfferLocally(msg.offerId, msg.reason || 'Cancelled by peer', stopCodeErrorKey(msg.code));
        break;

      case 'transfer_resume':
        await answerResume(msg.offerId);
        break;

      case 'transfer_resume_wait':
        if (outgoingOffer?.offerId === msg.offerId && outgoingOffer.resumeTimer) extendResumeWait(set, outgoingOffer);
        break;

      case 'transfer_resume_ok':
        if (outgoingOffer?.offerId === msg.offerId && outgoingOffer.resumeTimer) resumeSending(set, outgoingOffer, msg);
        break;
    }
  };

  return {
    pendingOffer: null,
    offerStorage: null,
    transfers: {},
    isSending: false,
    notice: null,

    initTransferEvents: () => {
      if (!leftoversSwept) {
        leftoversSwept = true;
        void sweepLeftovers();
      }
      // Listeners return their promise so callers (and tests) can await processing.
      const unsubControl = webrtcService.onControlMessage((msg) => handleControlMessage(msg));
      const unsubBinary = webrtcService.onBinaryChunk((chunk) => handleIncomingChunk(set, chunk));
      const unsubChannels = webrtcService.onChannelsOpen(handleChannelsOpen);
      return () => {
        unsubChannels();
        unsubControl();
        unsubBinary();
      };
    },

    sendOffer: async (files: File[], senderName = '') => {
      if (files.length === 0 || outgoingOffer) return;
      if (files.length > MAX_FILES_PER_OFFER) {
        logger.warn(`[Transfer] Refused to offer ${files.length} files (limit ${MAX_FILES_PER_OFFER})`);
        set(() => ({ notice: 'tooManyFiles' }));
        return;
      }

      const offerId = generateUUID();
      const chunkSize = webrtcService.getMaxChunkSize();
      const metadata: FileMetadata[] = files.map((file, idx) => ({
        id: `${offerId}:${idx}`,
        name: file.name,
        size: file.size,
        type: file.type || 'application/octet-stream',
        lastModified: file.lastModified,
        totalChunks: Math.ceil(file.size / chunkSize),
        chunkSize,
      }));

      const offer: TransferOfferPayload = {
        offerId,
        senderName,
        files: metadata,
        totalBytes: files.reduce((acc, f) => acc + f.size, 0),
        supportedMaxChunkSize: chunkSize,
        protocolVersion: TRANSFER_PROTOCOL_VERSION,
      };
      if (!checkOfferLimits(offer)) {
        logger.warn('[Transfer] Refused to send an offer outside the offer limits');
        set(() => ({ notice: 'invalidOffer' }));
        return;
      }

      const initialTransfers = offerRows(offerId, metadata, 'upload');
      set(() => ({ notice: null }));
      const sent = webrtcService.sendControl({ type: 'file_offer', offer });

      if (!sent) {
        for (const id of Object.keys(initialTransfers)) {
          initialTransfers[id] = { ...initialTransfers[id], status: 'failed', error: 'Connection is not ready' };
        }
        set((state) => ({ transfers: { ...state.transfers, ...initialTransfers } }));
        return;
      }

      outgoingOffer = { offerId, files, metadata, payload: offer, accepted: false, index: 0, run: new AbortController() };
      set((state) => ({ isSending: true, transfers: { ...state.transfers, ...initialTransfers } }));
    },

    acceptOffer: async (offerId: string, destination: ReceiveDestination = { kind: 'none' }) => {
      const { pendingOffer } = get();
      if (!pendingOffer || pendingOffer.offerId !== offerId) return;

      const storage = get().offerStorage ?? (await evaluateOfferStorage(pendingOffer));

      const offer: IncomingOffer = {
        offerId,
        files: pendingOffer.files,
        index: 0,
        storageId: generateUUID(),
        mode: storage.mode,
        destination,
        awaitingResume: false,
      };
      // Open the first file before accepting: if that fails the offer stays pending and the caller shows the error.
      const writer = offer.files.length > 0 ? createWriter(offer, 0) : null;
      if (writer instanceof OpfsWriter) {
        try {
          await writer.ready;
        } catch (err) {
          writer.abort().catch((cleanupErr: unknown) => logger.warn('[Transfer] Could not delete the unopened file:', cleanupErr));
          throw err;
        }
      }
      // The offer may have been cancelled or replaced while the first file was opening.
      if (get().pendingOffer?.offerId !== offerId) {
        writer?.abort().catch((cleanupErr: unknown) => logger.warn('[Transfer] Could not delete the unused file:', cleanupErr));
        return;
      }
      if (writer instanceof OpfsWriter) void requestPersistence();

      await resetReceiver('Replaced by a new offer');
      incomingOffer = offer;
      if (writer) {
        startReceivingFile(offer.files[0], writer);
      }

      const initialTransfers = offerRows(offerId, offer.files, 'download', { status: 'queued' });
      set((state) => ({ pendingOffer: null, offerStorage: null, transfers: { ...state.transfers, ...initialTransfers } }));

      // Accepted without a connection: the sender repeats the offer on the next one.
      offer.awaitingResume = !sendAccept(offerId, pendingOffer.supportedMaxChunkSize);
    },

    rejectOffer: (offerId: string, reason = 'Declined by peer') => {
      set({ pendingOffer: null, offerStorage: null });
      sendReject(offerId, { reason });
    },

    cancelTransfer: (fileId: string) => {
      const transfer = get().transfers[fileId];
      if (!transfer) return;
      const { offerId, direction } = transfer;
      if (direction === 'upload') {
        cancelOutgoing(offerId, { reason: 'Cancelled by peer' });
      } else {
        webrtcService.sendControl({ type: 'transfer_cancel', offerId, reason: 'Cancelled by peer' });
      }
      void cancelOfferLocally(offerId, 'Cancelled');
    },

    pauseTransfers: () => {
      isPaused = true;
      pauseCount++;
      const noSpeed = { speedBytesPerSec: 0, etaSeconds: 0 };
      if (outgoingOffer) {
        patchActiveOfferTransfers(set, outgoingOffer.offerId, noSpeed);
        outgoingOffer.run.abort();
        clearTimeout(outgoingOffer.resumeTimer);
        outgoingOffer.resumeTimer = undefined;
      }
      if (incomingOffer) {
        patchActiveOfferTransfers(set, incomingOffer.offerId, noSpeed);
        clearTrailingTimer();
        clearResumeRequestTimer();
        // The sender repeats file_complete after it resumes.
        pendingComplete = null;
        incomingOffer.awaitingResume = true;
      }
    },

    clearFinished: () => {
      set((state) => {
        const active: Record<string, TransferProgress> = {};
        for (const [id, transfer] of Object.entries(state.transfers)) {
          // A saving file is still being written to its destination.
          if (ACTIVE_STATUSES.includes(transfer.status) || transfer.status === 'saving') {
            active[id] = transfer;
          }
        }
        return { transfers: active };
      });
    },

    resetSessionTransfers: (clearAll = true) => {
      endOutgoingOffer(set);
      void resetReceiver('Session terminated');
      // Offers belong to the pair.
      stoppedOutgoing.clear();
      incomingOutcomes.clear();
      isPaused = false;
      pauseCount++;

      if (clearAll) {
        set({ pendingOffer: null, offerStorage: null, transfers: {}, isSending: false, notice: null });
        return;
      }
      set((state) => {
        const updated = { ...state.transfers };
        for (const [id, transfer] of Object.entries(updated)) {
          if (ACTIVE_STATUSES.includes(transfer.status)) {
            updated[id] = { ...transfer, status: 'failed', error: 'Connection lost', speedBytesPerSec: 0, etaSeconds: 0 };
          }
        }
        return { pendingOffer: null, offerStorage: null, transfers: updated, isSending: false, notice: null };
      });
    },

    clearNotice: () => set({ notice: null }),
  };
});
