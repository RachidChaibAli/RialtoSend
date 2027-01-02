import type {
  ControlMessage,
  FileMetadata,
  TransferOfferPayload,
  TransferStopCode,
} from '../types/transfer.types';

/** Most files one offer may list; the receiver rejects larger offers and the sender refuses to make them. */
export const MAX_FILES_PER_OFFER = 10000;
/** Longest file name, in characters, that an offer may carry. */
export const MAX_FILE_NAME_LENGTH = 1024;

const STOP_CODES: readonly TransferStopCode[] = ['protocol_version', 'disk_full', 'invalid_offer'];

type Fields = Record<string, unknown>;

function isRecord(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const isString = (value: unknown): value is string => typeof value === 'string';
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isPosition = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
const isOptional = <T>(value: unknown, check: (v: unknown) => v is T): value is T | undefined =>
  value === undefined || check(value);

/** A stop code from a newer build is dropped rather than failing the whole message. */
function stopCode(value: unknown): TransferStopCode | undefined {
  return STOP_CODES.find((code) => code === value);
}

function parseFile(value: unknown): FileMetadata | null {
  if (!isRecord(value)) return null;
  const { id, name, size, type, lastModified, totalChunks, chunkSize } = value;
  if (!isString(id) || !isString(name) || !isNumber(size) || !isString(type)) return null;
  if (!isNumber(lastModified) || !isNumber(totalChunks) || !isNumber(chunkSize)) return null;
  return { id, name, size, type, lastModified, totalChunks, chunkSize };
}

function parseOffer(value: unknown): TransferOfferPayload | null {
  if (!isRecord(value)) return null;
  const { offerId, senderName, files, totalBytes, supportedMaxChunkSize, protocolVersion } = value;
  if (!isString(offerId) || !isString(senderName) || !Array.isArray(files) || !isNumber(totalBytes)) return null;
  if (!isOptional(supportedMaxChunkSize, isNumber) || !isOptional(protocolVersion, isNumber)) return null;
  const parsedFiles: FileMetadata[] = [];
  for (const file of files) {
    const parsed = parseFile(file);
    if (!parsed) return null;
    parsedFiles.push(parsed);
  }
  return { offerId, senderName, files: parsedFiles, totalBytes, supportedMaxChunkSize, protocolVersion };
}

function parseFields(msg: Fields): ControlMessage | null {
  const { offerId, fileId, reason } = msg;
  switch (msg.type) {
    case 'file_offer': {
      const offer = parseOffer(msg.offer);
      return offer ? { type: 'file_offer', offer } : null;
    }
    case 'file_accept': {
      const { agreedChunkSize, protocolVersion } = msg;
      if (!isString(offerId) || !isOptional(agreedChunkSize, isNumber) || !isOptional(protocolVersion, isNumber)) return null;
      return { type: 'file_accept', offerId, agreedChunkSize, protocolVersion };
    }
    case 'file_reject':
    case 'transfer_cancel':
      if (!isString(offerId) || !isOptional(reason, isString)) return null;
      return { type: msg.type, offerId, reason, code: stopCode(msg.code) };
    case 'file_complete': {
      const { totalBytes } = msg;
      if (!isString(fileId) || !isOptional(totalBytes, isNumber)) return null;
      return { type: 'file_complete', fileId, totalBytes };
    }
    case 'file_ack': {
      const { status, bytesReceived, error } = msg;
      if (!isString(fileId) || (status !== 'ok' && status !== 'error')) return null;
      if (!isOptional(bytesReceived, isNumber) || !isOptional(error, isString)) return null;
      return { type: 'file_ack', fileId, status, bytesReceived, error };
    }
    case 'transfer_resume':
    case 'transfer_resume_wait':
      return isString(offerId) ? { type: msg.type, offerId } : null;
    case 'transfer_resume_ok': {
      const { fileIndex, offset, agreedChunkSize } = msg;
      if (!isString(offerId) || !isPosition(fileIndex) || !isPosition(offset) || !isNumber(agreedChunkSize)) return null;
      return { type: 'transfer_resume_ok', offerId, fileIndex, offset, agreedChunkSize };
    }
    default:
      return null;
  }
}

/** The control message in `text`, or null when it is not JSON, has an unknown type or does not match its type's shape. */
export function parseControlMessage(text: string): ControlMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  return isRecord(value) ? parseFields(value) : null;
}

/** Whether an offer is within the limits every receiver accepts (see the file-transfer spec). */
export function checkOfferLimits(offer: TransferOfferPayload): boolean {
  const { files } = offer;
  if (files.length < 1 || files.length > MAX_FILES_PER_OFFER) return false;
  let sum = 0;
  for (const file of files) {
    if (file.name.length < 1 || file.name.length > MAX_FILE_NAME_LENGTH) return false;
    if (!Number.isSafeInteger(file.size) || file.size < 0) return false;
    sum += file.size;
  }
  return Number.isSafeInteger(sum) && sum === offer.totalBytes;
}
