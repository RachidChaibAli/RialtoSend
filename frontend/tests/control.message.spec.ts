import { describe, expect, it } from 'vitest';
import {
  MAX_FILE_NAME_LENGTH,
  MAX_FILES_PER_OFFER,
  checkOfferLimits,
  parseControlMessage,
} from '../src/services/controlMessage';
import type { ControlMessage, FileMetadata, TransferOfferPayload } from '../src/types/transfer.types';

function file(index: number, overrides: Partial<FileMetadata> = {}): FileMetadata {
  return {
    id: `o:${index}`,
    name: `file-${index}.bin`,
    size: 10,
    type: 'application/octet-stream',
    lastModified: 1,
    totalChunks: 1,
    chunkSize: 65536,
    ...overrides,
  };
}

function offer(files: FileMetadata[], totalBytes = files.reduce((sum, f) => sum + f.size, 0)): TransferOfferPayload {
  return { offerId: 'o', senderName: 'Swift Otter#048213', files, totalBytes, supportedMaxChunkSize: 65536, protocolVersion: 2 };
}

describe('parseControlMessage (FE-CTL)', () => {
  const valid: ControlMessage[] = [
    { type: 'file_offer', offer: offer([file(0)]) },
    { type: 'file_accept', offerId: 'o', agreedChunkSize: 65536, protocolVersion: 2 },
    { type: 'file_reject', offerId: 'o', reason: 'no', code: 'invalid_offer' },
    { type: 'file_complete', fileId: 'o:0', totalBytes: 10 },
    { type: 'file_ack', fileId: 'o:0', status: 'ok', bytesReceived: 10 },
    { type: 'transfer_cancel', offerId: 'o', reason: 'stop', code: 'disk_full' },
    { type: 'transfer_resume', offerId: 'o' },
    { type: 'transfer_resume_wait', offerId: 'o' },
    { type: 'transfer_resume_ok', offerId: 'o', fileIndex: 1, offset: 0, agreedChunkSize: 65536 },
  ];

  it.each(valid)('FE-CTL-01: parses a valid $type', (msg) => {
    expect(parseControlMessage(JSON.stringify(msg))).toMatchObject(msg);
  });

  it.each([
    ['a missing field', { type: 'file_accept' }],
    ['a wrong field type', { type: 'file_complete', fileId: 7 }],
    ['an unknown type', { type: 'file_resume', offerId: 'o' }],
    ['a malformed file in an offer', { type: 'file_offer', offer: { ...offer([file(0)]), files: [{ id: 'o:0' }] } }],
    ['an ack with an unknown status', { type: 'file_ack', fileId: 'o:0', status: 'maybe' }],
    ['a resume without an offer', { type: 'transfer_resume' }],
    ['a negative file index', { type: 'transfer_resume_ok', offerId: 'o', fileIndex: -1, offset: 0, agreedChunkSize: 1024 }],
    ['a negative offset', { type: 'transfer_resume_ok', offerId: 'o', fileIndex: 0, offset: -1, agreedChunkSize: 1024 }],
    ['a fractional file index', { type: 'transfer_resume_ok', offerId: 'o', fileIndex: 0.5, offset: 0, agreedChunkSize: 1024 }],
    ['a fractional offset', { type: 'transfer_resume_ok', offerId: 'o', fileIndex: 0, offset: 1.5, agreedChunkSize: 1024 }],
    ['a resume answer without an offset', { type: 'transfer_resume_ok', offerId: 'o', fileIndex: 0, agreedChunkSize: 1024 }],
    ['an array', []],
  ])('FE-CTL-02: rejects %s', (_label, msg) => {
    expect(parseControlMessage(JSON.stringify(msg))).toBeNull();
  });

  it('FE-CTL-03: rejects non-JSON', () => {
    expect(parseControlMessage('not json {')).toBeNull();
  });

  it('FE-CTL-04: drops a stop code it does not know instead of rejecting the message', () => {
    const msg = parseControlMessage(JSON.stringify({ type: 'transfer_cancel', offerId: 'o', code: 'from_the_future' }));
    expect(msg).toEqual({ type: 'transfer_cancel', offerId: 'o', reason: undefined, code: undefined });
  });
});

describe('checkOfferLimits (FE-CTL)', () => {
  it('FE-CTL-05: accepts an offer at the file limit', () => {
    const files = Array.from({ length: MAX_FILES_PER_OFFER }, (_, i) => file(i));
    expect(checkOfferLimits(offer(files))).toBe(true);
  });

  it('FE-CTL-06: rejects an offer over the file limit', () => {
    const files = Array.from({ length: MAX_FILES_PER_OFFER + 1 }, (_, i) => file(i));
    expect(checkOfferLimits(offer(files))).toBe(false);
  });

  it('FE-CTL-07: rejects an empty offer', () => {
    expect(checkOfferLimits(offer([]))).toBe(false);
  });

  it.each([
    ['a name over the limit', file(0, { name: 'a'.repeat(MAX_FILE_NAME_LENGTH + 1) })],
    ['an empty name', file(0, { name: '' })],
    ['a negative size', file(0, { size: -1 })],
    ['a fractional size', file(0, { size: 1.5 })],
  ])('FE-CTL-08: rejects a file with %s', (_label, bad) => {
    expect(checkOfferLimits(offer([bad]))).toBe(false);
  });

  it('FE-CTL-09: accepts a name at the limit', () => {
    expect(checkOfferLimits(offer([file(0, { name: 'a'.repeat(MAX_FILE_NAME_LENGTH) })]))).toBe(true);
  });

  it('FE-CTL-10: rejects a totalBytes that differs from the sum of the sizes', () => {
    expect(checkOfferLimits(offer([file(0), file(1)], 21))).toBe(false);
  });
});
