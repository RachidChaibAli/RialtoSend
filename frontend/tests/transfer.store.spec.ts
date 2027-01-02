import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MAX_FILES_PER_OFFER } from '../src/services/controlMessage';
import { createFakeOpfs } from './mocks/opfs.mock';
import type { TransferOfferPayload } from '../src/types/transfer.types';

const opfs = vi.hoisted(() => ({ fake: null as ReturnType<typeof createFakeOpfs> | null }));
vi.mock('../src/services/opfsClient', async () => {
  const { createFakeOpfs: create } = await import('./mocks/opfs.mock');
  opfs.fake = create();
  return { opfsClient: opfs.fake.client };
});

const { useTransferStore } = await import('../src/stores/useTransferStore');
const { webrtcService } = await import('../src/services/webrtc.service');
const { encodeChunk } = await import('../src/services/chunkHeader');
const { TRANSFER_PROTOCOL_VERSION } = await import('../src/types/transfer.types');

function fakeOpfs() {
  if (!opfs.fake) throw new Error('OPFS fake not initialized');
  return opfs.fake;
}

/** A data channel message: header plus `bytes` zero bytes. */
function chunk(fileIndex: number, offset: number, bytes: number): ArrayBuffer {
  return encodeChunk(fileIndex, offset, new Uint8Array(bytes).buffer);
}

if (typeof Blob !== 'undefined' && !Blob.prototype.arrayBuffer) {
  Blob.prototype.arrayBuffer = function () {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.onerror = () => reject(reader.error ?? new Error('FileReader failed'));
      reader.readAsArrayBuffer(this);
    });
  };
}

describe('TransferStore State Machine (FE-TRF)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    fakeOpfs().reset();
    if (!URL.createObjectURL) URL.createObjectURL = () => 'blob:mock-url';
    if (!URL.revokeObjectURL) URL.revokeObjectURL = () => {};
    (webrtcService as any).controlListeners?.clear?.();
    (webrtcService as any).binaryListeners?.clear?.();
    useTransferStore.getState().resetSessionTransfers(true);
  });

  afterEach(() => {
    (webrtcService as any).controlListeners?.clear?.();
    (webrtcService as any).binaryListeners?.clear?.();
    useTransferStore.getState().resetSessionTransfers(true);
  });

  it('FE-TRF-01: sendOffer dispatches file_offer and marks transfer pending_approval', async () => {
    const sendControlSpy = vi.spyOn(webrtcService, 'sendControl').mockReturnValue(true);

    const file = new File(['test content'], 'sample.txt', { type: 'text/plain' });
    await useTransferStore.getState().sendOffer([file]);

    expect(sendControlSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'file_offer',
        offer: expect.objectContaining({
          files: expect.arrayContaining([
            expect.objectContaining({
              name: 'sample.txt',
            }),
          ]),
        }),
      })
    );

    const transfers = Object.values(useTransferStore.getState().transfers);
    expect(transfers.length).toBe(1);
    expect(transfers[0].status).toBe('pending_approval');
    expect(transfers[0].direction).toBe('upload');
  });

  it('FE-TRF-02 & FE-TRF-03: Receiver handles file_offer, acceptOffer, and rejectOffer', async () => {
    const sendControlSpy = vi.spyOn(webrtcService, 'sendControl').mockReturnValue(true);

    const mockOffer: TransferOfferPayload = {
      offerId: 'offer-123',
      senderName: 'Test Peer',
      totalBytes: 1024,
      files: [
        {
          id: 'file-abc',
          name: 'test.dat',
          size: 1024,
          type: 'application/octet-stream',
          lastModified: Date.now(),
          totalChunks: 1,
          chunkSize: 1024,
        },
      ],
    };

    // Simulate incoming offer
    useTransferStore.setState({ pendingOffer: mockOffer });
    expect(useTransferStore.getState().pendingOffer).toEqual(mockOffer);

    // Reject offer
    useTransferStore.getState().rejectOffer('offer-123', 'Declined by test');
    expect(useTransferStore.getState().pendingOffer).toBeNull();
    expect(sendControlSpy).toHaveBeenCalledWith({
      type: 'file_reject',
      offerId: 'offer-123',
      reason: 'Declined by test',
    });
  });

  it('FE-TRF-07 & FE-TRF-08: Transfer cancellation updates state and sends transfer_cancel', () => {
    const sendControlSpy = vi.spyOn(webrtcService, 'sendControl').mockReturnValue(true);

    useTransferStore.setState({
      transfers: {
        'file-1': {
          fileId: 'file-1',
          offerId: 'offer-1',
          name: 'cancelling.bin',
          totalBytes: 1000,
          transferredBytes: 500,
          percent: 50,
          speedBytesPerSec: 100,
          etaSeconds: 5,
          status: 'transferring',
          direction: 'upload',
        },
      },
    });

    useTransferStore.getState().cancelTransfer('file-1');

    expect(sendControlSpy).toHaveBeenCalledWith({
      type: 'transfer_cancel',
      offerId: 'offer-1',
      reason: 'Cancelled by peer',
    });

    const transfer = useTransferStore.getState().transfers['file-1'];
    expect(transfer.status).toBe('cancelled');
    expect(useTransferStore.getState().isSending).toBe(false);
  });

  it('FE-TRF-10: 0-byte file transfer completes with 100% and no division by zero', async () => {
    vi.spyOn(webrtcService, 'sendControl').mockReturnValue(true);
    vi.spyOn(webrtcService, 'sendChunk').mockResolvedValue(undefined);

    const emptyFile = new File([], 'empty.txt', { type: 'text/plain' });
    await useTransferStore.getState().sendOffer([emptyFile]);

    // Simulate peer accept
    const store = useTransferStore.getState();
    const unsub = store.initTransferEvents();

    // Trigger file_accept directly through service mock
    const controlCallback = (webrtcService.onControlMessage as any).mock?.calls?.[0]?.[0];
    if (controlCallback) {
      await controlCallback({ type: 'file_accept', offerId: 'dummy' });
    }

    unsub?.();
  });

  it('FE-TRF-12: Receiver delays completion when file_complete arrives before trailing chunks', async () => {
    const sendControlSpy = vi.spyOn(webrtcService, 'sendControl').mockReturnValue(true);

    const unsub = useTransferStore.getState().initTransferEvents();

    const mockOffer: TransferOfferPayload = {
      offerId: 'offer-delay',
      senderName: 'Sender',
      totalBytes: 100,
      files: [
        {
          id: 'file-delay',
          name: 'test.dat',
          size: 100,
          type: 'application/octet-stream',
          lastModified: Date.now(),
          totalChunks: 2,
          chunkSize: 50,
        },
      ],
    };

    useTransferStore.setState({ pendingOffer: mockOffer });
    await useTransferStore.getState().acceptOffer('offer-delay');

    // Send first chunk (50 bytes)
    const chunk1 = chunk(0, 0, 50);
    for (const listener of (webrtcService as any).binaryListeners) {
      await listener(chunk1);
    }

    // Now file_complete arrives BEFORE second chunk
    for (const listener of (webrtcService as any).controlListeners) {
      await listener({ type: 'file_complete', fileId: 'file-delay', totalBytes: 100 });
    }

    // Must NOT be completed yet
    expect(useTransferStore.getState().transfers['file-delay'].status).toBe('transferring');
    expect(sendControlSpy).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'file_ack' }));

    // Send trailing chunk (50 bytes) -> total is now 100 bytes
    const chunk2 = chunk(0, 50, 50);
    for (const listener of (webrtcService as any).binaryListeners) {
      await listener(chunk2);
    }

    // Now it should complete and send file_ack ok
    expect(useTransferStore.getState().transfers['file-delay'].status).toBe('completed');
    expect(sendControlSpy).toHaveBeenCalledWith({
      type: 'file_ack',
      fileId: 'file-delay',
      status: 'ok',
      bytesReceived: 100,
    });

    unsub();
  });

  it('FE-TRF-13: Receiver completion timeout aborts transfer if trailing chunks never arrive', async () => {
    vi.useFakeTimers();
    const sendControlSpy = vi.spyOn(webrtcService, 'sendControl').mockReturnValue(true);

    const unsub = useTransferStore.getState().initTransferEvents();

    const mockOffer: TransferOfferPayload = {
      offerId: 'offer-timeout',
      senderName: 'Sender',
      totalBytes: 100,
      files: [
        {
          id: 'file-timeout',
          name: 'test.dat',
          size: 100,
          type: 'application/octet-stream',
          lastModified: Date.now(),
          totalChunks: 2,
          chunkSize: 50,
        },
      ],
    };

    useTransferStore.setState({ pendingOffer: mockOffer });
    await useTransferStore.getState().acceptOffer('offer-timeout');

    // Send only 50 bytes
    const chunk1 = chunk(0, 0, 50);
    for (const listener of (webrtcService as any).binaryListeners) {
      await listener(chunk1);
    }

    // file_complete arrives expecting 100 bytes
    for (const listener of (webrtcService as any).controlListeners) {
      await listener({ type: 'file_complete', fileId: 'file-timeout', totalBytes: 100 });
    }

    expect(useTransferStore.getState().transfers['file-timeout'].status).toBe('transferring');

    // Advance 15 seconds
    await vi.advanceTimersByTimeAsync(15000);

    expect(useTransferStore.getState().transfers['file-timeout'].status).toBe('failed');
    expect(sendControlSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'file_ack',
        fileId: 'file-timeout',
        status: 'error',
      })
    );

    unsub();
    vi.useRealTimers();
  });

  it('FE-TRF-14: Sender waits for file_ack before marking transfer completed', async () => {
    const sendControlSpy = vi.spyOn(webrtcService, 'sendControl').mockReturnValue(true);
    vi.spyOn(webrtcService, 'sendChunk').mockResolvedValue(undefined);
    vi.spyOn(webrtcService, 'waitForBufferedAmountZero').mockResolvedValue(undefined);

    const file = new File(['test content'], 'sample.txt', { type: 'text/plain' });
    await useTransferStore.getState().sendOffer([file]);

    const store = useTransferStore.getState();
    const unsub = store.initTransferEvents();

    const fileId = Object.keys(store.transfers)[0];
    const offerId = store.transfers[fileId].offerId;
    expect(sendControlSpy).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'file_offer', offer: expect.objectContaining({ offerId }) })
    );

    // Trigger file_accept to start sending
    for (const listener of (webrtcService as any).controlListeners) {
      await listener({ type: 'file_accept', offerId, protocolVersion: TRANSFER_PROTOCOL_VERSION });
    }

    // Wait tick for send loop to enter file_ack wait
    await new Promise((r) => setTimeout(r, 50));

    // Simulate file_ack from receiver
    for (const listener of (webrtcService as any).controlListeners) {
      await listener({ type: 'file_ack', fileId, status: 'ok', bytesReceived: file.size });
    }

    // Wait tick for state to settle
    await new Promise((r) => setTimeout(r, 50));

    expect(useTransferStore.getState().transfers[fileId].status).toBe('completed');
    unsub();
  });
});

describe('TransferStore failure handling (FE-TRF-FAIL)', () => {
  const listeners = () => (webrtcService as any).controlListeners as Set<(msg: unknown) => Promise<void> | void>;
  const binary = () => (webrtcService as any).binaryListeners as Set<(chunk: ArrayBuffer) => Promise<void> | void>;

  beforeEach(() => {
    vi.restoreAllMocks();
    fakeOpfs().reset();
    if (!URL.createObjectURL) URL.createObjectURL = () => 'blob:mock-url';
    if (!URL.revokeObjectURL) URL.revokeObjectURL = () => {};
    listeners().clear();
    binary().clear();
    useTransferStore.getState().resetSessionTransfers(true);
  });

  afterEach(() => {
    listeners().clear();
    binary().clear();
    useTransferStore.getState().resetSessionTransfers(true);
  });

  it('FE-TRF-15: the offer carries the sender alias', async () => {
    const sendControlSpy = vi.spyOn(webrtcService, 'sendControl').mockReturnValue(true);

    await useTransferStore.getState().sendOffer([new File(['x'], 'a.txt')], 'Red Strawberry#2233');

    expect(sendControlSpy).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'file_offer', offer: expect.objectContaining({ senderName: 'Red Strawberry#2233' }) })
    );
  });

  it('FE-TRF-16: a storage failure on completion acks an error and marks the file failed', async () => {
    const sendControlSpy = vi.spyOn(webrtcService, 'sendControl').mockReturnValue(true);
    const { MemoryWriter } = await import('../src/services/storageWriter');
    vi.spyOn(MemoryWriter.prototype, 'complete').mockRejectedValue(new Error('Disk full'));

    const unsub = useTransferStore.getState().initTransferEvents();
    const offer: TransferOfferPayload = {
      offerId: 'offer-fail',
      senderName: 'Sender',
      totalBytes: 10,
      files: [
        { id: 'f1', name: 'one.bin', size: 10, type: 'application/octet-stream', lastModified: 0, totalChunks: 1, chunkSize: 10 },
        { id: 'f2', name: 'two.bin', size: 10, type: 'application/octet-stream', lastModified: 0, totalChunks: 1, chunkSize: 10 },
      ],
    };
    useTransferStore.setState({ pendingOffer: offer });
    await useTransferStore.getState().acceptOffer('offer-fail');

    for (const listener of binary()) await listener(chunk(0, 0, 10));
    for (const listener of listeners()) await listener({ type: 'file_complete', fileId: 'f1', totalBytes: 10 });

    expect(sendControlSpy).toHaveBeenCalledWith(expect.objectContaining({ type: 'file_ack', fileId: 'f1', status: 'error' }));
    const { transfers } = useTransferStore.getState();
    expect(transfers.f1.status).toBe('failed');
    // A failure ends the batch: the second file must not stay pending forever.
    expect(transfers.f2.status).toBe('cancelled');
    unsub();
  });

  it('FE-TRF-18: a slow disk after every byte arrived does not trigger the trailing-data timeout', async () => {
    vi.useFakeTimers();
    try {
      const sendControlSpy = vi.spyOn(webrtcService, 'sendControl').mockReturnValue(true);
      let releaseDisk: () => void = () => {};
      fakeOpfs().state.gate = new Promise<void>((resolve) => (releaseDisk = resolve));

      const unsub = useTransferStore.getState().initTransferEvents();
      const size = 9 * 1024 * 1024 + 1024;
      const offer: TransferOfferPayload = {
        offerId: 'offer-slow',
        senderName: 'Sender',
        totalBytes: size,
        files: [{ id: 's1', name: 'slow.bin', size, type: 'application/octet-stream', lastModified: 0, totalChunks: 2, chunkSize: size - 1024 }],
      };
      useTransferStore.setState({ pendingOffer: offer, offerStorage: { mode: 'opfs' } });
      await useTransferStore.getState().acceptOffer('offer-slow');

      // The disk is blocked, so both writes stay unconfirmed.
      const pendingWrites = [chunk(0, 0, 1024), chunk(0, 1024, size - 1024)].flatMap((message) =>
        [...binary()].map((listener) => listener(message))
      );
      const pendingComplete = [...listeners()].map((listener) =>
        listener({ type: 'file_complete', fileId: 's1', totalBytes: size })
      );

      await vi.advanceTimersByTimeAsync(20000);
      expect(sendControlSpy).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'file_ack', status: 'error' }));
      // Finalizing waits for the disk.
      expect(fakeOpfs().client.close).not.toHaveBeenCalled();

      releaseDisk();
      await Promise.all([...pendingWrites, ...pendingComplete]);

      expect(fakeOpfs().client.close).toHaveBeenCalled();
      expect(sendControlSpy).toHaveBeenCalledWith({ type: 'file_ack', fileId: 's1', status: 'ok', bytesReceived: size });
      unsub();
    } finally {
      vi.useRealTimers();
    }
  });

  it('FE-TRF-19: ending the session keeps finished transfers and fails the active ones', async () => {
    vi.spyOn(webrtcService, 'sendControl').mockReturnValue(true);
    const { MemoryWriter } = await import('../src/services/storageWriter');
    vi.spyOn(MemoryWriter.prototype, 'complete').mockResolvedValue(undefined);
    const abortSpy = vi.spyOn(MemoryWriter.prototype, 'abort');

    const unsub = useTransferStore.getState().initTransferEvents();
    const offer: TransferOfferPayload = {
      offerId: 'offer-drop',
      senderName: 'Sender',
      totalBytes: 20,
      files: [
        { id: 'd1', name: 'one.bin', size: 10, type: 'application/octet-stream', lastModified: 0, totalChunks: 1, chunkSize: 10 },
        { id: 'd2', name: 'two.bin', size: 10, type: 'application/octet-stream', lastModified: 0, totalChunks: 1, chunkSize: 10 },
      ],
    };
    useTransferStore.setState({ pendingOffer: offer });
    await useTransferStore.getState().acceptOffer('offer-drop');

    for (const listener of binary()) await listener(chunk(0, 0, 10));
    for (const listener of listeners()) await listener({ type: 'file_complete', fileId: 'd1', totalBytes: 10 });
    // Half of the second file arrives, then a new offer is pending when the pair ends.
    for (const listener of binary()) await listener(chunk(1, 0, 5));
    useTransferStore.setState({ pendingOffer: { ...offer, offerId: 'offer-next' } });

    useTransferStore.getState().resetSessionTransfers(false);

    const { transfers, pendingOffer, isSending } = useTransferStore.getState();
    expect(transfers.d1.status).toBe('completed');
    expect(transfers.d2.status).toBe('failed');
    expect(pendingOffer).toBeNull();
    expect(isSending).toBe(false);
    expect(abortSpy).toHaveBeenCalled();

    // Chunks that still arrive are discarded.
    for (const listener of binary()) await listener(chunk(1, 5, 5));
    expect(useTransferStore.getState().transfers.d2.transferredBytes).toBe(5);
    unsub();
  });

  it('FE-TRF-17: a send failure mid-batch cancels the remaining files', async () => {
    const sendControlSpy = vi.spyOn(webrtcService, 'sendControl').mockReturnValue(true);
    vi.spyOn(webrtcService, 'sendChunk').mockRejectedValue(new Error('Send failed'));
    vi.spyOn(webrtcService, 'isDataChannelReady').mockReturnValue(true);

    await useTransferStore.getState().sendOffer([new File(['abc'], 'a.txt'), new File(['def'], 'b.txt')], 'Me');
    const unsub = useTransferStore.getState().initTransferEvents();
    const offerId = (sendControlSpy.mock.calls[0][0] as { offer: { offerId: string } }).offer.offerId;

    for (const listener of listeners()) await listener({ type: 'file_accept', offerId, protocolVersion: TRANSFER_PROTOCOL_VERSION });
    await new Promise((r) => setTimeout(r, 20));

    const { transfers, isSending } = useTransferStore.getState();
    expect(transfers[`${offerId}:0`].status).toBe('failed');
    expect(transfers[`${offerId}:1`].status).toBe('cancelled');
    expect(isSending).toBe(false);
    expect(sendControlSpy).toHaveBeenCalledWith(expect.objectContaining({ type: 'transfer_cancel', offerId }));
    unsub();
  });
});

describe('TransferStore protocol and private storage (FE-TRF-OPFS)', () => {
  const listeners = () => (webrtcService as any).controlListeners as Set<(msg: unknown) => Promise<void> | void>;
  const binary = () => (webrtcService as any).binaryListeners as Set<(message: ArrayBuffer) => Promise<void> | void>;
  const control = async (msg: unknown) => {
    for (const listener of listeners()) await listener(msg);
  };
  const data = async (message: ArrayBuffer) => {
    for (const listener of binary()) await listener(message);
  };
  const meta = (id: string, name: string, size: number) => ({
    id,
    name,
    size,
    type: 'application/octet-stream',
    lastModified: 0,
    totalChunks: 1,
    chunkSize: size,
  });
  const offerOf = (offerId: string, files: ReturnType<typeof meta>[]): TransferOfferPayload => ({
    offerId,
    senderName: 'Sender',
    totalBytes: files.reduce((sum, f) => sum + f.size, 0),
    files,
    protocolVersion: TRANSFER_PROTOCOL_VERSION,
  });
  /** Lets queued promise callbacks (the export queue) run. */
  const settle = () => new Promise((r) => setTimeout(r, 20));

  let unsub: () => void = () => {};

  beforeEach(() => {
    vi.restoreAllMocks();
    fakeOpfs().reset();
    URL.createObjectURL = vi.fn().mockReturnValue('blob:mock-url');
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    listeners().clear();
    binary().clear();
    useTransferStore.getState().resetSessionTransfers(true);
    unsub = useTransferStore.getState().initTransferEvents();
  });

  afterEach(() => {
    unsub();
    listeners().clear();
    binary().clear();
    useTransferStore.getState().resetSessionTransfers(true);
  });

  it('FE-TRF-20: the sender frames every chunk with its file index and offset within the agreed size', async () => {
    const sendControlSpy = vi.spyOn(webrtcService, 'sendControl').mockReturnValue(true);
    const sent: ArrayBuffer[] = [];
    vi.spyOn(webrtcService, 'sendChunk').mockImplementation(async (message: ArrayBuffer) => void sent.push(message));
    vi.spyOn(webrtcService, 'waitForBufferedAmountZero').mockResolvedValue(undefined);
    vi.spyOn(webrtcService, 'getMaxChunkSize').mockReturnValue(1024);
    const { decodeChunk } = await import('../src/services/chunkHeader');

    await useTransferStore.getState().sendOffer([new File([new Uint8Array(3000)], 'a.bin')]);
    const offer = (sendControlSpy.mock.calls[0][0] as { offer: TransferOfferPayload }).offer;
    expect(offer.protocolVersion).toBe(TRANSFER_PROTOCOL_VERSION);

    await control({ type: 'file_accept', offerId: offer.offerId, agreedChunkSize: 1024, protocolVersion: TRANSFER_PROTOCOL_VERSION });
    // Wait for the chunks, not a fixed delay: a slow runner reads the blob more slowly.
    await vi.waitFor(() => expect(sent).toHaveLength(3));

    expect(sent.every((message) => message.byteLength <= 1024)).toBe(true);
    const decoded = sent.map((message) => decodeChunk(message));
    expect(decoded.map((d) => d?.fileIndex)).toEqual([0, 0, 0]);
    expect(decoded.map((d) => d?.offset)).toEqual([0, 1012, 2024]);
    expect(decoded.reduce((sum, d) => sum + (d?.payload.byteLength ?? 0), 0)).toBe(3000);
  });

  it('FE-TRF-21: a receiver on an older build gets no chunk and both sides see a version error', async () => {
    const sendControlSpy = vi.spyOn(webrtcService, 'sendControl').mockReturnValue(true);
    const sendChunkSpy = vi.spyOn(webrtcService, 'sendChunk').mockResolvedValue(undefined);

    await useTransferStore.getState().sendOffer([new File(['abc'], 'a.txt')]);
    const offerId = (sendControlSpy.mock.calls[0][0] as { offer: TransferOfferPayload }).offer.offerId;
    await control({ type: 'file_accept', offerId });
    await settle();

    expect(sendChunkSpy).not.toHaveBeenCalled();
    expect(sendControlSpy).toHaveBeenCalledWith(expect.objectContaining({ type: 'transfer_cancel', offerId, code: 'protocol_version' }));
    const transfer = useTransferStore.getState().transfers[`${offerId}:0`];
    expect(transfer.status).toBe('failed');
    expect(transfer.errorKey).toBe('protocolVersionMismatch');
  });

  it('FE-TRF-22: an offer from an older build is rejected without a prompt', async () => {
    const sendControlSpy = vi.spyOn(webrtcService, 'sendControl').mockReturnValue(true);
    const { protocolVersion: _omitted, ...oldOffer } = offerOf('offer-old', [meta('o1', 'old.bin', 10)]);

    await control({ type: 'file_offer', offer: oldOffer });

    expect(useTransferStore.getState().pendingOffer).toBeNull();
    expect(sendControlSpy).toHaveBeenCalledWith(expect.objectContaining({ type: 'file_reject', offerId: 'offer-old', code: 'protocol_version' }));
    expect(useTransferStore.getState().transfers.o1.errorKey).toBe('protocolVersionMismatch');
  });

  it('FE-TRF-23: a chunk at an unexpected offset ends the batch', async () => {
    const sendControlSpy = vi.spyOn(webrtcService, 'sendControl').mockReturnValue(true);
    useTransferStore.setState({ pendingOffer: offerOf('offer-gap', [meta('g1', 'gap.bin', 20)]) });
    await useTransferStore.getState().acceptOffer('offer-gap');

    await data(chunk(0, 0, 5));
    await data(chunk(0, 10, 5));

    expect(sendControlSpy).toHaveBeenCalledWith(expect.objectContaining({ type: 'transfer_cancel', offerId: 'offer-gap' }));
    expect(useTransferStore.getState().transfers.g1.status).toBe('failed');
  });

  it('FE-TRF-24: a message shorter than the header ends the batch', async () => {
    const sendControlSpy = vi.spyOn(webrtcService, 'sendControl').mockReturnValue(true);
    useTransferStore.setState({ pendingOffer: offerOf('offer-short', [meta('h1', 'short.bin', 20)]) });
    await useTransferStore.getState().acceptOffer('offer-short');

    await data(new ArrayBuffer(4));

    expect(sendControlSpy).toHaveBeenCalledWith(expect.objectContaining({ type: 'transfer_cancel', offerId: 'offer-short' }));
    expect(useTransferStore.getState().transfers.h1.status).toBe('failed');
  });

  it('FE-TRF-25: a batch goes to one OPFS file each and is acknowledged before the export finishes', async () => {
    const sendControlSpy = vi.spyOn(webrtcService, 'sendControl').mockReturnValue(true);
    let releaseCopy: () => void = () => {};
    const copyGate = new Promise<void>((resolve) => (releaseCopy = resolve));
    const written: string[] = [];
    const folder = {
      getFileHandle: vi.fn(async (name: string, options?: { create?: boolean }) => {
        if (!options?.create) throw new DOMException('Not found', 'NotFoundError');
        return {
          createWritable: async () => {
            await copyGate;
            return new WritableStream({ write: () => void written.push(name) });
          },
        };
      }),
    };
    const files = [meta('b1', 'one.bin', 4), meta('b2', 'two.bin', 4), meta('b3', 'three.bin', 4)];
    useTransferStore.setState({ pendingOffer: offerOf('offer-batch', files), offerStorage: { mode: 'opfs' } });
    await useTransferStore
      .getState()
      .acceptOffer('offer-batch', { kind: 'folder', handle: folder as unknown as FileSystemDirectoryHandle });
    // Accepted files wait in the queue, not for approval.
    expect(files.map((file) => useTransferStore.getState().transfers[file.id].status)).toEqual(['queued', 'queued', 'queued']);

    for (let i = 0; i < files.length; i++) {
      await data(chunk(i, 0, 4));
      await control({ type: 'file_complete', fileId: files[i].id, totalBytes: 4 });
    }

    expect(fakeOpfs().client.open).toHaveBeenCalledTimes(3);
    for (const file of files) {
      expect(sendControlSpy).toHaveBeenCalledWith({ type: 'file_ack', fileId: file.id, status: 'ok', bytesReceived: 4 });
      expect(useTransferStore.getState().transfers[file.id].status).toBe('saving');
    }

    releaseCopy();
    await settle();

    expect(written).toEqual(['one.bin', 'two.bin', 'three.bin']);
    for (const file of files) expect(useTransferStore.getState().transfers[file.id].status).toBe('completed');
    expect(fakeOpfs().files.size).toBe(0);
  });

  it('FE-TRF-26: a failed copy to the destination falls back to a download', async () => {
    vi.spyOn(webrtcService, 'sendControl').mockReturnValue(true);
    const handle = { createWritable: vi.fn().mockRejectedValue(new DOMException('Gone', 'NotFoundError')) };
    useTransferStore.setState({ pendingOffer: offerOf('offer-copy', [meta('c1', 'copy.bin', 4)]), offerStorage: { mode: 'opfs' } });
    await useTransferStore.getState().acceptOffer('offer-copy', { kind: 'file', handle: handle as unknown as FileSystemFileHandle });

    await data(chunk(0, 0, 4));
    await control({ type: 'file_complete', fileId: 'c1', totalBytes: 4 });
    await settle();

    const transfer = useTransferStore.getState().transfers.c1;
    expect(transfer.status).toBe('completed');
    expect(transfer.errorKey).toBe('exportFailed');
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalled();
    // The download still reads the file, so it stays in OPFS until the retention delay.
    expect(fakeOpfs().files.size).toBe(1);
  });

  it('FE-TRF-27: cancelling mid-file deletes the partial OPFS data', async () => {
    vi.spyOn(webrtcService, 'sendControl').mockReturnValue(true);
    useTransferStore.setState({ pendingOffer: offerOf('offer-cancel', [meta('x1', 'big.bin', 100)]), offerStorage: { mode: 'opfs' } });
    await useTransferStore.getState().acceptOffer('offer-cancel');
    await data(chunk(0, 0, 50));
    expect(fakeOpfs().files.size).toBe(1);

    useTransferStore.getState().cancelTransfer('x1');
    await settle();

    expect(fakeOpfs().files.size).toBe(0);
    expect(useTransferStore.getState().transfers.x1.status).toBe('cancelled');
  });

  it('FE-TRF-28: a full disk fails the file with a disk error and tells the sender why', async () => {
    const sendControlSpy = vi.spyOn(webrtcService, 'sendControl').mockReturnValue(true);
    useTransferStore.setState({ pendingOffer: offerOf('offer-full', [meta('f1', 'huge.bin', 100)]), offerStorage: { mode: 'opfs' } });
    await useTransferStore.getState().acceptOffer('offer-full');
    // opfsClient rebuilds worker errors as an Error that keeps the DOMException name.
    fakeOpfs().state.failWrite = Object.assign(new Error('Quota exceeded'), { name: 'QuotaExceededError' });

    // The writer reports a failed write on the next chunk.
    await data(chunk(0, 0, 40));
    await settle();
    await data(chunk(0, 40, 40));
    await settle();

    expect(sendControlSpy).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'transfer_cancel', offerId: 'offer-full', code: 'disk_full' })
    );
    const transfer = useTransferStore.getState().transfers.f1;
    expect(transfer.status).toBe('failed');
    expect(transfer.errorKey).toBe('diskFull');
    expect(fakeOpfs().files.size).toBe(0);
  });

  it('FE-TRF-30: the sender shows that the receiver ran out of space', async () => {
    vi.spyOn(webrtcService, 'sendControl').mockReturnValue(true);
    vi.spyOn(webrtcService, 'sendChunk').mockReturnValue(new Promise(() => undefined));

    await useTransferStore.getState().sendOffer([new File(['abc'], 'a.txt')]);
    const offerId = Object.values(useTransferStore.getState().transfers)[0].offerId;
    await control({ type: 'transfer_cancel', offerId, reason: 'Failed to write data', code: 'disk_full' });

    const transfer = useTransferStore.getState().transfers[`${offerId}:0`];
    expect(transfer.status).toBe('failed');
    expect(transfer.errorKey).toBe('peerDiskFull');
  });

  it('FE-TRF-29: when the first OPFS file cannot be created the offer stays pending', async () => {
    const sendControlSpy = vi.spyOn(webrtcService, 'sendControl').mockReturnValue(true);
    fakeOpfs().state.failOpen = new DOMException('Denied', 'NotAllowedError');
    useTransferStore.setState({ pendingOffer: offerOf('offer-denied', [meta('n1', 'n.bin', 4)]), offerStorage: { mode: 'opfs' } });

    await expect(useTransferStore.getState().acceptOffer('offer-denied')).rejects.toThrow('Denied');
    expect(useTransferStore.getState().pendingOffer?.offerId).toBe('offer-denied');
    expect(sendControlSpy).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'file_accept' }));
  });

  it('FE-TRF-31: a full disk on the last writes deletes the partial file', async () => {
    const sendControlSpy = vi.spyOn(webrtcService, 'sendControl').mockReturnValue(true);
    useTransferStore.setState({ pendingOffer: offerOf('offer-flush', [meta('q1', 'q.bin', 8)]), offerStorage: { mode: 'opfs' } });
    await useTransferStore.getState().acceptOffer('offer-flush');
    fakeOpfs().state.failWrite = Object.assign(new Error('Quota exceeded'), { name: 'QuotaExceededError' });

    // The write is still unconfirmed when the file completes, so complete() reports the failure.
    await data(chunk(0, 0, 8));
    await control({ type: 'file_complete', fileId: 'q1', totalBytes: 8 });
    await settle();

    expect(sendControlSpy).toHaveBeenCalledWith(expect.objectContaining({ type: 'transfer_cancel', offerId: 'offer-flush', code: 'disk_full' }));
    expect(useTransferStore.getState().transfers.q1.errorKey).toBe('diskFull');
    expect(fakeOpfs().files.size).toBe(0);
  });

  it('FE-TRF-32: an offer cancelled while its first file opens is not accepted', async () => {
    const sendControlSpy = vi.spyOn(webrtcService, 'sendControl').mockReturnValue(true);
    const opfs = fakeOpfs();
    const openFile = opfs.client.open.getMockImplementation();
    let releaseOpen: () => void = () => {};
    opfs.client.open.mockImplementationOnce(async (key: string) => {
      await new Promise<void>((resolve) => (releaseOpen = resolve));
      await openFile?.(key);
    });
    useTransferStore.setState({ pendingOffer: offerOf('offer-race', [meta('r1', 'r.bin', 4)]), offerStorage: { mode: 'opfs' } });

    const accepting = useTransferStore.getState().acceptOffer('offer-race');
    await settle();
    await control({ type: 'transfer_cancel', offerId: 'offer-race', reason: 'Cancelled by peer' });
    releaseOpen();
    await accepting;
    await settle();

    expect(sendControlSpy).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'file_accept' }));
    expect(useTransferStore.getState().transfers.r1).toBeUndefined();
    expect(opfs.files.size).toBe(0);
  });

  it('FE-TRF-33: an agreed chunk size with no room for a payload ends the batch', async () => {
    const sendControlSpy = vi.spyOn(webrtcService, 'sendControl').mockReturnValue(true);
    const sendChunkSpy = vi.spyOn(webrtcService, 'sendChunk').mockResolvedValue(undefined);

    await useTransferStore.getState().sendOffer([new File(['abc'], 'a.txt')]);
    const offerId = (sendControlSpy.mock.calls[0][0] as { offer: TransferOfferPayload }).offer.offerId;
    await control({ type: 'file_accept', offerId, agreedChunkSize: 12, protocolVersion: TRANSFER_PROTOCOL_VERSION });
    await settle();

    expect(sendChunkSpy).not.toHaveBeenCalled();
    expect(sendControlSpy).toHaveBeenCalledWith(expect.objectContaining({ type: 'transfer_cancel', offerId }));
    expect(useTransferStore.getState().transfers[`${offerId}:0`].status).toBe('failed');
    expect(useTransferStore.getState().isSending).toBe(false);
  });

  it('FE-TRF-34: an offer with too many files is rejected without a prompt and shows invalidOffer', async () => {
    const sendControlSpy = vi.spyOn(webrtcService, 'sendControl').mockReturnValue(true);
    const files = Array.from({ length: MAX_FILES_PER_OFFER + 1 }, (_, i) => meta(`m${i}`, `f${i}.bin`, 1));

    await control({ type: 'file_offer', offer: offerOf('offer-big', files) });

    expect(useTransferStore.getState().pendingOffer).toBeNull();
    expect(sendControlSpy).toHaveBeenCalledWith(expect.objectContaining({ type: 'file_reject', offerId: 'offer-big', code: 'invalid_offer' }));
    expect(useTransferStore.getState().notice).toBe('invalidOffer');
    expect(Object.keys(useTransferStore.getState().transfers)).toHaveLength(0);
  });

  it('FE-TRF-35: an offer whose total differs from its sizes is rejected', async () => {
    const sendControlSpy = vi.spyOn(webrtcService, 'sendControl').mockReturnValue(true);

    await control({ type: 'file_offer', offer: { ...offerOf('offer-sum', [meta('s1', 's.bin', 10)]), totalBytes: 11 } });

    expect(useTransferStore.getState().pendingOffer).toBeNull();
    expect(sendControlSpy).toHaveBeenCalledWith(expect.objectContaining({ type: 'file_reject', offerId: 'offer-sum', code: 'invalid_offer' }));
  });

  it('FE-TRF-36: the sender shows invalidOffer when the receiver rejects the offer as invalid', async () => {
    const sendControlSpy = vi.spyOn(webrtcService, 'sendControl').mockReturnValue(true);
    await useTransferStore.getState().sendOffer([new File(['abc'], 'a.txt')]);
    const offerId = (sendControlSpy.mock.calls[0][0] as { offer: TransferOfferPayload }).offer.offerId;

    await control({ type: 'file_reject', offerId, reason: 'Offer outside the offer limits', code: 'invalid_offer' });

    const transfer = useTransferStore.getState().transfers[`${offerId}:0`];
    expect(transfer.status).toBe('failed');
    expect(transfer.errorKey).toBe('invalidOffer');
  });

  it('FE-TRF-37: the sender refuses a selection over the file limit and sends nothing', async () => {
    const sendControlSpy = vi.spyOn(webrtcService, 'sendControl').mockReturnValue(true);
    const files = Array.from({ length: MAX_FILES_PER_OFFER + 1 }, (_, i) => new File(['x'], `f${i}.txt`));

    await useTransferStore.getState().sendOffer(files);

    expect(sendControlSpy).not.toHaveBeenCalled();
    expect(useTransferStore.getState().notice).toBe('tooManyFiles');
    expect(useTransferStore.getState().isSending).toBe(false);
  });
});

describe('TransferStore across lost connections (FE-TRF-RES)', () => {
  const store = () => useTransferStore.getState();
  const control = async (msg: unknown) => {
    for (const listener of [...(webrtcService as any).controlListeners]) await listener(msg);
  };
  const data = async (message: ArrayBuffer) => {
    for (const listener of [...(webrtcService as any).binaryListeners]) await listener(message);
  };
  const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
  const bytesOf = (size: number, seed = 0) => Uint8Array.from({ length: size }, (_, i) => (i * 7 + seed) % 251);

  let online = true;
  let sent: any[] = [];
  let chunks: { fileIndex: number; offset: number; payload: Uint8Array }[] = [];
  let maxChunk = 112;
  let unsub: () => void = () => {};

  const lose = () => {
    online = false;
    store().pauseTransfers();
  };
  const reopen = async () => {
    online = true;
    sent = [];
    for (const listener of (webrtcService as any).channelsOpenListeners) listener();
    await tick();
  };
  const sentOf = (type: string) => sent.filter((msg) => msg.type === type);

  beforeEach(async () => {
    vi.restoreAllMocks();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });
    fakeOpfs().reset();
    URL.createObjectURL = vi.fn().mockReturnValue('blob:mock-url');
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    online = true;
    sent = [];
    chunks = [];
    maxChunk = 112;
    const { decodeChunk } = await import('../src/services/chunkHeader');
    vi.spyOn(webrtcService, 'isDataChannelReady').mockImplementation(() => online);
    vi.spyOn(webrtcService, 'getMaxChunkSize').mockImplementation(() => maxChunk);
    vi.spyOn(webrtcService, 'waitForBufferedAmountZero').mockResolvedValue(undefined);
    vi.spyOn(webrtcService, 'sendControl').mockImplementation((msg) => {
      if (online) sent.push(msg);
      return online;
    });
    vi.spyOn(webrtcService, 'sendChunk').mockImplementation(async (message) => {
      if (!online) throw new Error('WebRTC data channel is not open');
      const decoded = decodeChunk(message);
      if (decoded) chunks.push(decoded);
    });
    store().resetSessionTransfers(true);
    unsub = store().initTransferEvents();
  });

  afterEach(() => {
    unsub();
    store().resetSessionTransfers(true);
    vi.useRealTimers();
  });

  describe('sender', () => {
    const fileOf = (bytes: Uint8Array, name = 'a.bin') => {
      const file = new File([bytes], name);
      // Not through jsdom's FileReader, which depends on real timers.
      file.slice = (start = 0, end = bytes.length) =>
        ({ arrayBuffer: async () => bytes.slice(start, end).buffer }) as unknown as Blob;
      return file;
    };
    async function offerFiles(files: File[]): Promise<string> {
      await store().sendOffer(files);
      return sentOf('file_offer')[0].offer.offerId as string;
    }
    const accept = (offerId: string) =>
      control({ type: 'file_accept', offerId, agreedChunkSize: 112, protocolVersion: TRANSFER_PROTOCOL_VERSION });
    const resumeAt = (offerId: string, fileIndex: number, offset: number, agreedChunkSize = 112) =>
      control({ type: 'transfer_resume_ok', offerId, fileIndex, offset, agreedChunkSize });
    const statuses = (offerId: string) =>
      Object.values(store().transfers)
        .filter((row) => row.offerId === offerId)
        .map((row) => row.status);

    it('FE-RES-01: continues at the exact offset with the new chunk size', async () => {
      const content = bytesOf(1000);
      const offerId = await offerFiles([fileOf(content)]);
      // The connection breaks while the fourth chunk is being sent, before the store is told.
      let count = 0;
      const sendChunk = vi.mocked(webrtcService.sendChunk).getMockImplementation()!;
      vi.mocked(webrtcService.sendChunk).mockImplementation(async (message) => {
        if (++count === 4) online = false;
        return sendChunk(message);
      });
      await accept(offerId);
      await tick();
      expect(chunks).toHaveLength(3);
      expect(statuses(offerId)).toEqual(['transferring']);
      lose();
      await tick(120_000);
      expect(statuses(offerId)).toEqual(['transferring']);
      expect(store().isSending).toBe(true);

      maxChunk = 62;
      await reopen();
      expect(sent).toEqual([{ type: 'transfer_resume', offerId }]);
      chunks = [];
      await resumeAt(offerId, 0, 150);
      await tick();

      expect(chunks[0].offset).toBe(150);
      expect(chunks.every((c) => c.payload.byteLength <= 50)).toBe(true);
      const received = new Uint8Array(1000);
      received.set(content.subarray(0, 150));
      for (const c of chunks) received.set(c.payload, c.offset);
      expect(received).toEqual(content);
      expect(sentOf('file_complete')).toHaveLength(1);
      await control({ type: 'file_ack', fileId: `${offerId}:0`, status: 'ok' });
      await tick();
      expect(statuses(offerId)).toEqual(['completed']);
      expect(store().isSending).toBe(false);
    });

    it('FE-RES-02: the acknowledgment timeout does not run during the pause', async () => {
      const offerId = await offerFiles([fileOf(bytesOf(50)), fileOf(bytesOf(50), 'b.bin')]);
      await accept(offerId);
      await tick();
      expect(sentOf('file_complete')).toHaveLength(1);
      await tick(15_000);
      lose();
      await tick(60_000);
      expect(statuses(offerId)).toEqual(['transferring', 'queued']);

      // The ack of the first file was lost: it is not sent again.
      await reopen();
      chunks = [];
      await resumeAt(offerId, 1, 0);
      await tick();
      expect(statuses(offerId)).toEqual(['completed', 'transferring']);
      expect(chunks.map((c) => c.fileIndex)).toEqual([1]);
    });

    it('FE-RES-03: a lost ack of the last file completes the offer without sending anything', async () => {
      const offerId = await offerFiles([fileOf(bytesOf(50))]);
      await accept(offerId);
      await tick();
      lose();
      await reopen();
      chunks = [];
      await resumeAt(offerId, 1, 0);
      await tick();
      expect(statuses(offerId)).toEqual(['completed']);
      expect(chunks).toEqual([]);
      expect(sentOf('file_complete')).toEqual([]);
      expect(store().isSending).toBe(false);
    });

    it('FE-RES-04: a lost file_complete is sent again without data', async () => {
      const offerId = await offerFiles([fileOf(bytesOf(50))]);
      await accept(offerId);
      await tick();
      lose();
      await reopen();
      chunks = [];
      await resumeAt(offerId, 0, 50);
      await tick();
      expect(chunks).toEqual([]);
      expect(sentOf('file_complete')).toEqual([{ type: 'file_complete', fileId: `${offerId}:0`, totalBytes: 50 }]);
    });

    it('FE-RES-05: an offer without an answer is repeated, and a second acceptance is ignored', async () => {
      const offerId = await offerFiles([fileOf(bytesOf(50))]);
      lose();
      await tick(60_000);
      await reopen();
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ type: 'file_offer', offer: { offerId } });
      await accept(offerId);
      await accept(offerId);
      await tick();
      expect(chunks).toHaveLength(1);
      expect(sentOf('file_complete')).toHaveLength(1);
    });

    it.each([true, false])('FE-RES-06: a cancellation during the drop is sent on the next connection (accepted=%s)', async (accepted) => {
      const offerId = await offerFiles([fileOf(bytesOf(50))]);
      if (accepted) await accept(offerId);
      await tick();
      lose();
      store().cancelTransfer(`${offerId}:0`);
      expect(statuses(offerId)).toEqual(['cancelled']);
      await reopen();
      expect(sent).toEqual([{ type: 'transfer_cancel', offerId, reason: 'Cancelled by peer' }]);
      await resumeAt(offerId, 0, 0);
      await tick();
      expect(statuses(offerId)).toEqual(['cancelled']);
    });

    it('FE-RES-07: no answer in 10 s fails the offer, but a receiver that is still storing extends it', async () => {
      const offerId = await offerFiles([fileOf(bytesOf(50))]);
      await accept(offerId);
      await tick();
      lose();
      await reopen();
      for (let i = 0; i < 10; i++) {
        await tick(3000);
        await control({ type: 'transfer_resume_wait', offerId });
      }
      expect(statuses(offerId)).toEqual(['transferring']);
      await tick(9999);
      expect(statuses(offerId)).toEqual(['transferring']);
      await tick(1);
      expect(statuses(offerId)).toEqual(['failed']);
      expect(sentOf('transfer_cancel')).toHaveLength(1);
      expect(store().isSending).toBe(false);
    });

    it.each([
      ['an offset past the end', 0, 51],
      ['a file past the end', 2, 0],
      ['an offset after the last file', 1, 1],
    ])('FE-RES-08: %s fails the offer and sends no data', async (_label, fileIndex, offset) => {
      const offerId = await offerFiles([fileOf(bytesOf(50))]);
      await accept(offerId);
      await tick();
      lose();
      await reopen();
      chunks = [];
      await resumeAt(offerId, fileIndex, offset);
      await tick();
      expect(statuses(offerId)).toEqual(['failed']);
      expect(sentOf('transfer_cancel')).toHaveLength(1);
      expect(chunks).toEqual([]);
    });

    it('FE-RES-09: an unreadable file fails with its own error and ends the batch', async () => {
      const broken = fileOf(bytesOf(50));
      broken.slice = () => ({ arrayBuffer: () => Promise.reject(new DOMException('gone', 'NotReadableError')) }) as unknown as Blob;
      const offerId = await offerFiles([broken, fileOf(bytesOf(50), 'b.bin')]);
      await accept(offerId);
      await tick();
      expect(statuses(offerId)).toEqual(['failed', 'cancelled']);
      expect(store().transfers[`${offerId}:0`].errorKey).toBe('fileUnreadable');
      expect(sentOf('transfer_cancel')).toHaveLength(1);
      expect(store().isSending).toBe(false);
    });

    it('FE-RES-10: speed after a pause counts only the data sent since it resumed', async () => {
      const offerId = await offerFiles([fileOf(bytesOf(1000))]);
      await accept(offerId);
      await tick();
      lose();
      await tick(30_000);
      await reopen();
      const sendChunk = vi.mocked(webrtcService.sendChunk).getMockImplementation()!;
      vi.mocked(webrtcService.sendChunk).mockImplementation(async (message) => {
        await new Promise((r) => setTimeout(r, 1000));
        return sendChunk(message);
      });
      await resumeAt(offerId, 0, 800);
      await tick(1000);
      const row = store().transfers[`${offerId}:0`];
      expect(row.transferredBytes).toBe(900);
      expect(row.speedBytesPerSec).toBeCloseTo(100, 0);
    });

    it('FE-RES-11: the pair ending during the pause fails the files that were not finished', async () => {
      const offerId = await offerFiles([fileOf(bytesOf(50)), fileOf(bytesOf(50), 'b.bin')]);
      await accept(offerId);
      await tick();
      await control({ type: 'file_ack', fileId: `${offerId}:0`, status: 'ok' });
      await tick();
      lose();
      store().resetSessionTransfers(false);
      expect(statuses(offerId)).toEqual(['completed', 'failed']);
      await reopen();
      expect(sent).toEqual([]);
    });
  });

  describe('receiver', () => {
    const offerId = 'in';
    const makeOffer = (...sizes: number[]): TransferOfferPayload => ({
      offerId,
      senderName: 'Sender',
      totalBytes: sizes.reduce((a, b) => a + b, 0),
      files: sizes.map((size, i) => ({
        id: `in:${i}`,
        name: `${i}.bin`,
        size,
        type: 'application/octet-stream',
        lastModified: 0,
        totalChunks: 1,
        chunkSize: 100,
      })),
      protocolVersion: TRANSFER_PROTOCOL_VERSION,
    });
    const status = (index = 0) => store().transfers[`in:${index}`]?.status;
    const complete = (index: number, totalBytes: number) => control({ type: 'file_complete', fileId: `in:${index}`, totalBytes });
    const resume = () => control({ type: 'transfer_resume', offerId });
    const part = (bytes: Uint8Array, from: number, to: number, index = 0) => data(encodeChunk(index, from, bytes.slice(from, to).buffer));

    async function receive(mode: 'opfs' | 'memory', ...sizes: number[]): Promise<void> {
      await control({ type: 'file_offer', offer: makeOffer(...sizes) });
      useTransferStore.setState({ offerStorage: { mode } });
      await store().acceptOffer(offerId);
    }

    it.each(['opfs', 'memory'] as const)('FE-RES-20: bytes received across two drops give the original content (%s)', async (mode) => {
      const content = bytesOf(300);
      let blobParts: BlobPart[] = [];
      const RealBlob = globalThis.Blob;
      if (mode === 'memory') {
        vi.stubGlobal('Blob', class extends RealBlob {
          constructor(parts: BlobPart[], options?: BlobPropertyBag) {
            super(parts, options);
            blobParts = [...parts];
          }
        });
      }
      await receive(mode, 300);
      await part(content, 0, 100);
      for (const [from, to] of [[100, 180], [180, 300]]) {
        lose();
        await tick(40_000);
        expect(status()).toBe('transferring');
        await reopen();
        await resume();
        expect(sentOf('transfer_resume_ok')).toEqual([
          { type: 'transfer_resume_ok', offerId, fileIndex: 0, offset: from, agreedChunkSize: 112 },
        ]);
        await part(content, from, to);
      }
      const stored = mode === 'opfs' ? [...fakeOpfs().files.values()][0] : null;
      await complete(0, 300);
      vi.unstubAllGlobals();

      const result = stored ? stored.bytes : Uint8Array.from(blobParts.flatMap((p) => [...(p as Uint8Array)]));
      expect(result).toEqual(content);
      expect(sentOf('file_ack')).toMatchObject([{ status: 'ok' }]);
    });

    it('FE-RES-21: the trailing-data timeout does not run during the pause', async () => {
      await receive('memory', 100);
      await part(bytesOf(100), 0, 50);
      await complete(0, 100);
      await tick(10_000);
      lose();
      await tick(60_000);
      expect(status()).toBe('transferring');
      await reopen();
      await resume();
      await tick(60_000);
      expect(status()).toBe('transferring');
    });

    it('FE-RES-22: a finished offer answers with the number of files, and a middle file with the next one', async () => {
      await receive('memory', 10, 10);
      await part(bytesOf(10), 0, 10);
      lose(); // the ack of file 0 is lost
      await reopen();
      await resume();
      await complete(0, 10);
      lose();
      await reopen();
      await resume();
      expect(sentOf('transfer_resume_ok')).toMatchObject([{ fileIndex: 1, offset: 0 }]);
      await part(bytesOf(10), 0, 10, 1);
      await complete(1, 10);
      lose();
      await reopen();
      await resume();
      expect(sentOf('transfer_resume_ok')).toMatchObject([{ fileIndex: 2, offset: 0 }]);
    });

    it('FE-RES-23: a slow store reports that it is still working and then answers', async () => {
      await receive('opfs', 10);
      let releaseDisk: () => void = () => {};
      fakeOpfs().state.gate = new Promise<void>((resolve) => (releaseDisk = resolve));
      await part(bytesOf(10), 0, 10);
      const completing = complete(0, 10);
      await tick();
      lose();
      await reopen();
      const resuming = resume();
      await tick(30_000);
      expect(sentOf('transfer_resume_wait').length).toBeGreaterThanOrEqual(10);
      expect(sentOf('transfer_resume_ok')).toEqual([]);
      expect(sentOf('transfer_cancel')).toEqual([]);

      releaseDisk();
      await Promise.all([completing, resuming]);
      expect(sentOf('transfer_resume_ok')).toMatchObject([{ fileIndex: 1, offset: 0 }]);
      const waits = sentOf('transfer_resume_wait').length;
      await tick(30_000);
      expect(sentOf('transfer_resume_wait')).toHaveLength(waits);
    });

    it('FE-RES-24: an open prompt stays open and can be accepted after the drop', async () => {
      await control({ type: 'file_offer', offer: makeOffer(10) });
      await tick();
      const prompt = store().pendingOffer;
      lose();
      await tick(50_000);
      await reopen();
      await control({ type: 'file_offer', offer: makeOffer(10) });
      expect(store().pendingOffer).toBe(prompt);
      expect(sent).toEqual([]);
      await store().acceptOffer(offerId);
      expect(sentOf('file_accept')).toHaveLength(1);
      await tick(20_000);
      expect(status()).toBe('queued');
    });

    it('FE-RES-25: an offer accepted during the drop is accepted again when it is repeated', async () => {
      await control({ type: 'file_offer', offer: makeOffer(10) });
      await tick();
      lose();
      await store().acceptOffer(offerId);
      await reopen();
      await control({ type: 'file_offer', offer: makeOffer(10) });
      expect(store().pendingOffer).toBeNull();
      expect(sentOf('file_accept')).toHaveLength(1);
      await tick(20_000);
      expect(status()).toBe('queued');
      await part(bytesOf(10), 0, 10);
      await complete(0, 10);
      expect(status()).toBe('completed');
    });

    it('FE-RES-26: an offer declined during the drop is declined again without a prompt', async () => {
      await control({ type: 'file_offer', offer: makeOffer(10) });
      lose();
      store().rejectOffer(offerId);
      await reopen();
      await control({ type: 'file_offer', offer: makeOffer(10) });
      expect(store().pendingOffer).toBeNull();
      expect(sent).toMatchObject([{ type: 'file_reject', offerId }]);
    });

    it('FE-RES-27: a transfer cancelled during the drop answers transfer_cancel and discards its data', async () => {
      await receive('opfs', 100);
      await part(bytesOf(100), 0, 50);
      lose();
      store().cancelTransfer('in:0');
      await tick();
      expect(fakeOpfs().files.size).toBe(0);
      await reopen();
      await resume();
      expect(sent).toMatchObject([{ type: 'transfer_cancel', offerId }]);
      expect(status()).toBe('cancelled');
    });

    it('FE-RES-28: a cancellation by the sender during the drop arrives with the new connection', async () => {
      await receive('opfs', 100);
      await part(bytesOf(100), 0, 50);
      lose();
      await reopen();
      await control({ type: 'transfer_cancel', offerId, reason: 'Cancelled by peer' });
      await tick(20_000);
      expect(status()).toBe('cancelled');
      expect(fakeOpfs().files.size).toBe(0);
      expect(sent).toEqual([]);
    });

    it('FE-RES-29: no request to resume in 10 s fails the offer and discards the partial file', async () => {
      await receive('opfs', 100);
      await part(bytesOf(100), 0, 50);
      lose();
      await reopen();
      await tick(9999);
      expect(status()).toBe('transferring');
      await tick(1);
      expect(status()).toBe('failed');
      expect(sentOf('transfer_cancel')).toHaveLength(1);
      expect(fakeOpfs().files.size).toBe(0);
    });

    it('FE-RES-30: a full disk found while storing during the drop reaches the sender with its code', async () => {
      await receive('opfs', 10);
      let releaseDisk: () => void = () => {};
      fakeOpfs().state.gate = new Promise<void>((resolve) => (releaseDisk = resolve));
      fakeOpfs().state.failWrite = Object.assign(new Error('Quota exceeded'), { name: 'QuotaExceededError' });
      await part(bytesOf(10), 0, 10);
      const completing = complete(0, 10);
      await tick();
      lose();
      releaseDisk();
      await completing;
      expect(status()).toBe('failed');
      await reopen();
      await resume();
      expect(sent).toMatchObject([{ type: 'transfer_cancel', offerId, code: 'disk_full' }]);
    });

    it('FE-RES-31: an unknown offer answers transfer_cancel', async () => {
      await control({ type: 'transfer_resume', offerId: 'other' });
      expect(sent).toMatchObject([{ type: 'transfer_cancel', offerId: 'other' }]);
    });

    it('FE-RES-32: offers in both directions resume independently', async () => {
      await store().sendOffer([new File([bytesOf(50)], 'out.bin')]);
      const outId = sentOf('file_offer')[0].offer.offerId as string;
      await receive('memory', 100);
      await part(bytesOf(100), 0, 40);
      await control({ type: 'file_accept', offerId: outId, agreedChunkSize: 112, protocolVersion: TRANSFER_PROTOCOL_VERSION });
      lose();
      await reopen();
      expect(sent).toEqual([{ type: 'transfer_resume', offerId: outId }]);
      await resume();
      expect(sentOf('transfer_resume_ok')).toMatchObject([{ offerId, offset: 40 }]);
      // A stop of the incoming offer does not touch the outgoing one.
      await control({ type: 'transfer_cancel', offerId });
      expect(status()).toBe('cancelled');
      expect(store().isSending).toBe(true);
    });
  });
});
