import { create } from 'zustand';
import {
  TRANSFER_PROTOCOL_VERSION,
  type ControlMessage,
  type FileMetadata,
  type TransferErrorKey,
  type TransferOfferPayload,
  type TransferProgress,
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
const UI_UPDATE_INTERVAL_MS = 250;

/** Reads a Blob slice into an ArrayBuffer, in browsers and in the test environment. */
async function readBlobAsArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === 'function') {
    return await blob.arrayBuffer();
  }
  return await new Response(blob).arrayBuffer();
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
  clearFinished: () => void;
  resetSessionTransfers: (clearAll?: boolean) => void;
  clearNotice: () => void;
}

type SetState = (fn: (state: TransferStore) => Partial<TransferStore>) => void;

// --- Sender state -----------------------------------------------------------

interface OutgoingOffer {
  offerId: string;
  files: File[];
  metadata: FileMetadata[];
}

/** The offer this side is sending. Set to null to stop the send loop. */
let outgoingOffer: OutgoingOffer | null = null;

// --- Receiver state ---------------------------------------------------------

interface IncomingOffer {
  offerId: string;
  files: FileMetadata[];
  index: number;
  /** Local OPFS directory name; never derived from peer data. */
  storageId: string;
  mode: StorageMode;
  destination: ReceiveDestination;
}

let incomingOffer: IncomingOffer | null = null;
let activeWriter: IStorageWriter | null = null;
let receivedBytesCurrentFile = 0;
let pendingComplete: { fileId: string; totalBytes: number } | null = null;
let trailingTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
let receiverStartTime = 0;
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

/** Stops receiving: aborts the writer and forgets the incoming offer. */
async function resetReceiver(abortReason: string): Promise<void> {
  clearTrailingTimer();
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

function progressPatch(transferred: number, total: number, startTime: number, now: number): Partial<TransferProgress> {
  const elapsedSec = Math.max(0.1, (now - startTime) / 1000);
  const avgSpeed = transferred / elapsedSec;
  const remaining = Math.max(0, total - transferred);
  return {
    transferredBytes: transferred,
    percent: total > 0 ? Math.min(100, Math.round((transferred / total) * 100)) : 100,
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
        void resetReceiver('Timeout waiting for trailing data');
      }, TRAILING_DATA_TIMEOUT_MS);
    }
    return;
  }

  clearTrailingTimer();
  pendingComplete = null;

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
    await resetReceiver('Storage error');
    return;
  }

  // Acknowledge once the bytes are stored: exporting can take longer than the sender's ack timeout.
  webrtcService.sendControl({
    type: 'file_ack',
    fileId: file.id,
    status: 'ok',
    bytesReceived: receivedBytesCurrentFile,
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

  offer.index++;
  const next = currentReceivingFile();
  if (next) {
    startReceivingFile(next, createWriter(offer, offer.index));
  } else {
    incomingOffer = null;
    receivedBytesCurrentFile = 0;
  }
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
    await resetReceiver('Protocol error');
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
      ...progressPatch(receivedBytesCurrentFile, file.size, receiverStartTime, now),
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
    await resetReceiver('Storage error');
    return;
  }

  // The offer may have been cancelled while the write was pending.
  if (incomingOffer !== offer || currentReceivingFile() !== file) return;

  await checkAndFinalizeReceiverFile(set);
}

// --- Sender flow ------------------------------------------------------------

function waitForAck(fileId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      unsubscribe();
      resolve({ ok: false, error: 'Timeout waiting for receiver acknowledgment' });
    }, ACK_TIMEOUT_MS);

    const unsubscribe = webrtcService.onControlMessage((msg) => {
      if (msg.type === 'file_ack' && msg.fileId === fileId) {
        clearTimeout(timer);
        unsubscribe();
        resolve(msg.status === 'ok' ? { ok: true } : { ok: false, error: msg.error || 'Receiver reported a failure' });
      } else if (msg.type === 'transfer_cancel') {
        clearTimeout(timer);
        unsubscribe();
        resolve({ ok: false, error: msg.reason || 'Cancelled by peer' });
      }
    });
  });
}

/** Sends one file. Returns false when the batch must stop. */
async function sendFile(
  set: SetState,
  offer: OutgoingOffer,
  index: number,
  chunkSize: number
): Promise<boolean> {
  const file = offer.files[index];
  const meta = offer.metadata[index];
  // Each message carries the header, so the payload is smaller than the agreed chunk size.
  const payloadSize = chunkSize - CHUNK_HEADER_BYTES;
  const isActive = () => outgoingOffer === offer;
  patchTransfer(set, meta.id, { status: 'transferring' });

  let transferred = 0;
  const startTime = performance.now();
  let lastUiUpdate = startTime;

  // Read one chunk ahead so disk reads overlap with sending.
  let nextRead: Promise<ArrayBuffer> | null = file.size > 0 ? readBlobAsArrayBuffer(file.slice(0, payloadSize)) : null;

  while (nextRead) {
    const buffer = await nextRead;
    if (!isActive()) return false;

    const nextStart = transferred + buffer.byteLength;
    nextRead = nextStart < file.size ? readBlobAsArrayBuffer(file.slice(nextStart, nextStart + payloadSize)) : null;

    try {
      await webrtcService.sendChunk(encodeChunk(index, transferred, buffer));
    } catch (err) {
      if (!isActive()) return false;
      failFileAndBatch(set, offer.offerId, meta.id, errorMessage(err, 'Send error'));
      return false;
    }
    transferred = nextStart;

    const now = performance.now();
    if (now - lastUiUpdate >= UI_UPDATE_INTERVAL_MS || transferred >= file.size) {
      lastUiUpdate = now;
      patchTransfer(set, meta.id, progressPatch(transferred, file.size, startTime, now));
    }
  }

  try {
    await webrtcService.waitForBufferedAmountZero(BUFFER_DRAIN_TIMEOUT_MS);
  } catch (err) {
    if (!isActive()) return false;
    const error = errorMessage(err, 'Data channel did not drain');
    webrtcService.sendControl({ type: 'transfer_cancel', offerId: offer.offerId, reason: error });
    failFileAndBatch(set, offer.offerId, meta.id, error);
    return false;
  }
  if (!isActive()) return false;

  const ack = waitForAck(meta.id);
  webrtcService.sendControl({ type: 'file_complete', fileId: meta.id, totalBytes: file.size });
  const result = await ack;
  if (!isActive()) return false;

  if (!result.ok) {
    // On timeout the receiver may still be waiting: tell it to stop.
    webrtcService.sendControl({ type: 'transfer_cancel', offerId: offer.offerId, reason: result.error });
    failFileAndBatch(set, offer.offerId, meta.id, result.error);
    return false;
  }

  patchTransfer(set, meta.id, {
    status: 'completed',
    transferredBytes: file.size,
    percent: 100,
    speedBytesPerSec: 0,
    etaSeconds: 0,
  });
  return true;
}

async function startSendingFiles(set: SetState, offer: OutgoingOffer, agreedChunkSize?: number): Promise<void> {
  const chunkSize = Math.min(agreedChunkSize || webrtcService.getMaxChunkSize(), webrtcService.getMaxChunkSize());
  if (chunkSize <= CHUNK_HEADER_BYTES) {
    // No room for a payload: the send loop would never advance.
    const error = `Agreed chunk size ${chunkSize} is too small`;
    logger.error(`[Transfer] ${error}`);
    webrtcService.sendControl({ type: 'transfer_cancel', offerId: offer.offerId, reason: error });
    if (offer.metadata[0]) failFileAndBatch(set, offer.offerId, offer.metadata[0].id, error);
    if (outgoingOffer === offer) {
      outgoingOffer = null;
      set(() => ({ isSending: false }));
    }
    return;
  }
  patchActiveOfferTransfers(set, offer.offerId, { status: 'queued' });
  try {
    for (let i = 0; i < offer.files.length; i++) {
      const ok = await sendFile(set, offer, i, chunkSize);
      if (!ok) return;
    }
  } finally {
    if (outgoingOffer === offer) {
      outgoingOffer = null;
      set(() => ({ isSending: false }));
    }
  }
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
    if (outgoingOffer?.offerId === offerId) {
      outgoingOffer = null;
      set({ isSending: false });
    }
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

  /** Rejects an offer from a build with another protocol version, and shows why. */
  const rejectIncompatibleOffer = (offer: TransferOfferPayload) => {
    logger.warn(`[Transfer] Offer ${offer.offerId} uses protocol version ${offer.protocolVersion ?? 1}, expected ${TRANSFER_PROTOCOL_VERSION}`);
    webrtcService.sendControl({ type: 'file_reject', offerId: offer.offerId, reason: VERSION_MISMATCH_REASON, code: 'protocol_version' });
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
        if (!checkOfferLimits(msg.offer)) {
          // No rows: the offer may list too many files to show.
          logger.warn(`[Transfer] Rejected offer ${msg.offer.offerId}: outside the offer limits`);
          webrtcService.sendControl({ type: 'file_reject', offerId: msg.offer.offerId, reason: INVALID_OFFER_REASON, code: 'invalid_offer' });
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
        if (outgoingOffer?.offerId !== msg.offerId) break;
        if (msg.protocolVersion !== TRANSFER_PROTOCOL_VERSION) {
          // An older receiver would write the chunk headers into the file: send nothing.
          logger.warn(`[Transfer] Receiver uses protocol version ${msg.protocolVersion ?? 1}, expected ${TRANSFER_PROTOCOL_VERSION}`);
          webrtcService.sendControl({
            type: 'transfer_cancel',
            offerId: msg.offerId,
            reason: VERSION_MISMATCH_REASON,
            code: 'protocol_version',
          });
          await cancelOfferLocally(msg.offerId, VERSION_MISMATCH_REASON, 'protocolVersionMismatch');
          break;
        }
        void startSendingFiles(set, outgoingOffer, msg.agreedChunkSize);
        break;

      case 'file_reject': {
        if (outgoingOffer?.offerId === msg.offerId) {
          outgoingOffer = null;
          set({ isSending: false });
        }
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
      return () => {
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

      outgoingOffer = { offerId, files, metadata };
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

      const localMax = webrtcService.getMaxChunkSize();
      webrtcService.sendControl({
        type: 'file_accept',
        offerId,
        agreedChunkSize: Math.min(localMax, pendingOffer.supportedMaxChunkSize || localMax),
        protocolVersion: TRANSFER_PROTOCOL_VERSION,
      });
    },

    rejectOffer: (offerId: string, reason = 'Declined by peer') => {
      set({ pendingOffer: null, offerStorage: null });
      webrtcService.sendControl({ type: 'file_reject', offerId, reason });
    },

    cancelTransfer: (fileId: string) => {
      const transfer = get().transfers[fileId];
      if (!transfer) return;
      webrtcService.sendControl({ type: 'transfer_cancel', offerId: transfer.offerId, reason: 'Cancelled by peer' });
      void cancelOfferLocally(transfer.offerId, 'Cancelled');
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
      outgoingOffer = null;
      void resetReceiver('Session terminated');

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
