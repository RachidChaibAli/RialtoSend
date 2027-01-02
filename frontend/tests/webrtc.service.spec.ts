import { describe, it, expect, beforeEach, vi, afterEach, type MockInstance } from 'vitest';
import { MockRTCPeerConnection, MockRTCDataChannel } from './mocks/webrtc.mock';
import { WebRTCService } from '../src/services/webrtc.service';
import { signalingService } from '../src/services/signaling.service';
import { logger } from '../src/utils/logger';

describe('WebRTCService State Machine & Channels (FE-RTC)', () => {
  let service: WebRTCService;
  let mockPc: MockRTCPeerConnection;

  beforeEach(() => {
    vi.restoreAllMocks();

    // Mock global RTCPeerConnection and RTCSessionDescription
    globalThis.RTCPeerConnection = vi.fn((config) => {
      mockPc = new MockRTCPeerConnection(config);
      return mockPc as unknown as RTCPeerConnection;
    }) as any;

    globalThis.RTCSessionDescription = vi.fn((init) => init) as any;
    globalThis.RTCIceCandidate = vi.fn((init) => init) as any;

    service = new WebRTCService();
  });

  afterEach(() => {
    service.close();
  });

  it('FE-RTC-01: Initiator creates both p2p-control and p2p-data channels and sends Offer', async () => {
    const sendSignalSpy = vi.spyOn(signalingService, 'send').mockImplementation(() => true);

    await service.startPair(true);

    expect(mockPc.createDataChannel).toHaveBeenCalledWith('p2p-control', { ordered: true });
    expect(mockPc.createDataChannel).toHaveBeenCalledWith('p2p-data', { ordered: true });
    expect(mockPc.createOffer).toHaveBeenCalled();
    expect(mockPc.setLocalDescription).toHaveBeenCalled();

    expect(sendSignalSpy).toHaveBeenCalledWith({
      type: 'signal',
      signalType: 'offer',
      payload: { type: 'offer', sdp: 'mock-offer-sdp', attempt: 1 },
    });
  });

  it('FE-RTC-02: Receiver sets ondatachannel listener and handles incoming channels', async () => {
    await service.startPair(false);

    expect(mockPc.createDataChannel).not.toHaveBeenCalled();
    expect(mockPc.ondatachannel).toBeDefined();

    const controlChannel = new MockRTCDataChannel('p2p-control');
    const dataChannel = new MockRTCDataChannel('p2p-data');

    // Simulate incoming remote channels
    mockPc.simulateRemoteDataChannel(controlChannel);
    mockPc.simulateRemoteDataChannel(dataChannel);

    controlChannel.simulateOpen();
    dataChannel.simulateOpen();

    expect(service.isDataChannelReady()).toBe(true);
  });

  it('FE-RTC-03: Configuration strictly contains STUN servers and ZERO TURN servers', async () => {
    await service.startPair(true);

    const config = mockPc.configuration;
    expect(config.iceServers).toBeDefined();
    expect(config.iceServers!.length).toBeGreaterThan(0);

    for (const server of config.iceServers!) {
      const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
      for (const url of urls) {
        expect(url.toLowerCase()).not.toContain('turn:');
        expect(url.toLowerCase()).toContain('stun:');
      }
    }

    // Several hosts of one operator can share an IP, which hides a symmetric NAT.
    const operators = config.iceServers!.map((server) => String(server.urls).split(':')[1].split('.').slice(-2).join('.'));
    expect(operators.length).toBeGreaterThanOrEqual(3);
    expect(new Set(operators).size).toBe(operators.length);
  });

  describe('port prediction for a symmetric remote NAT', () => {
    const srflx = (port: number) => ({
      candidate: `candidate:1 1 udp 1677729535 203.0.113.7 ${port} typ srflx raddr 0.0.0.0 rport 0`,
      sdpMid: '0',
      sdpMLineIndex: 0,
    });
    const receive = (port: number) =>
      (service as any).handleRemoteSignal({ signalType: 'ice-candidate', payload: srflx(port) });
    const receiveOffer = () =>
      (service as any).handleRemoteSignal({ signalType: 'offer', payload: { type: 'offer', sdp: 'mock-sdp' } });

    beforeEach(() => {
      vi.spyOn(signalingService, 'send').mockImplementation(() => true);
    });

    it('FE-RTC-11: candidates received after the description add the nearby ports', async () => {
      await service.startPair(false);
      await receiveOffer();

      await receive(50000);
      expect(mockPc.iceCandidatesAdded).toEqual([srflx(50000)]);

      await receive(51000);
      expect(mockPc.iceCandidatesAdded[1]).toEqual(srflx(51000));
      expect(mockPc.iceCandidatesAdded).toHaveLength(2 + 40);
    });

    it('FE-RTC-12: queued candidates are all added before the predicted ones', async () => {
      await service.startPair(false);
      await receive(50000);
      await receive(51000);
      expect(mockPc.addIceCandidate).not.toHaveBeenCalled();

      await receiveOffer();

      expect(mockPc.iceCandidatesAdded.slice(0, 2)).toEqual([srflx(50000), srflx(51000)]);
      expect(mockPc.iceCandidatesAdded).toHaveLength(2 + 40);
    });

    it('FE-RTC-13: a rejected prediction is logged and the others are still added', async () => {
      const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
      const onError = vi.fn();
      service.onError(onError);
      await service.startPair(false);
      await receiveOffer();
      await receive(50000);

      const failure = new Error('refused');
      mockPc.addIceCandidate.mockResolvedValueOnce(undefined).mockRejectedValueOnce(failure);
      await receive(51000);

      expect(warnSpy).toHaveBeenCalledWith('[WebRTC] Failed to add predicted ICE candidate:', failure);
      expect(mockPc.addIceCandidate).toHaveBeenCalledTimes(2 + 40);
      expect(onError).not.toHaveBeenCalled();
    });

    it('FE-RTC-14: a new pair forgets the ports of the previous one', async () => {
      await service.startPair(false);
      await receiveOffer();
      await receive(50000);

      await service.startPair(false);
      await receiveOffer();
      await receive(51000);

      expect(mockPc.iceCandidatesAdded).toEqual([srflx(51000)]);
    });
  });

  it('FE-RTC-10: a rejected async message listener is logged and does not stop the other listeners', async () => {
    const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => {});
    await service.startPair(false);
    const dataChannel = new MockRTCDataChannel('p2p-data');
    mockPc.simulateRemoteDataChannel(dataChannel);

    const failure = new Error('handler failed');
    const other = vi.fn();
    service.onBinaryChunk(() => Promise.reject(failure));
    service.onBinaryChunk(other);
    dataChannel.simulateMessage(new ArrayBuffer(4));
    await new Promise((r) => setTimeout(r, 0));

    expect(other).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledWith('[WebRTC] Message listener failed:', failure);
  });

  it('FE-RTC-04 & FE-RTC-05: Remote ICE candidates are queued before remoteDescription and flushed after', async () => {
    await service.startPair(false);

    const candidate1 = { candidate: 'candidate:1 1 UDP ...', sdpMid: '0', sdpMLineIndex: 0 };
    const candidate2 = { candidate: 'candidate:2 1 UDP ...', sdpMid: '0', sdpMLineIndex: 0 };

    // Simulate ICE signals arriving while remoteDescription is not yet set
    (service as any).handleRemoteSignal({ signalType: 'ice-candidate', payload: candidate1 });
    (service as any).handleRemoteSignal({ signalType: 'ice-candidate', payload: candidate2 });

    expect(mockPc.iceCandidatesAdded.length).toBe(0);
    expect((service as any).pendingCandidates).toEqual([candidate1, candidate2]);

    // Now offer arrives
    await (service as any).handleRemoteSignal({ signalType: 'offer', payload: { type: 'offer', sdp: 'mock-sdp' } });

    // Both candidates must have been added
    expect(mockPc.addIceCandidate).toHaveBeenCalledTimes(2);
    expect((service as any).pendingCandidates.length).toBe(0);
  });

  it('FE-RTC-06 & FE-RTC-07: Fluid backpressure halts at high water mark (>512KB) and resumes on drain', async () => {
    await service.startPair(true);

    const dataChannel = mockPc.createdChannels.find((c) => c.label === 'p2p-data')!;
    dataChannel.simulateOpen();

    const dummyChunk = new ArrayBuffer(1024);

    // Below 512 KB: sendChunk should proceed immediately
    dataChannel.bufferedAmount = 100 * 1024;
    await service.sendChunk(dummyChunk);
    expect(dataChannel.send).toHaveBeenCalledTimes(1);

    // Above 512 KB: sendChunk should pause
    dataChannel.bufferedAmount = 600 * 1024;

    let sendFinished = false;
    const sendPromise = service.sendChunk(dummyChunk).then(() => {
      sendFinished = true;
    });

    // Give microtasks a cycle to verify it is paused
    await new Promise((r) => setTimeout(r, 10));
    expect(sendFinished).toBe(false);
    expect(dataChannel.send).toHaveBeenCalledTimes(1); // Not sent yet

    // Drain buffer below threshold
    dataChannel.bufferedAmount = 32 * 1024;
    dataChannel.simulateBufferedAmountLow();

    await sendPromise;
    expect(sendFinished).toBe(true);
    expect(dataChannel.send).toHaveBeenCalledTimes(2);
  });

  it('FE-RTC-08: Channel closure while waiting on backpressure throws immediately instead of deadlocking', async () => {
    await service.startPair(true);

    const dataChannel = mockPc.createdChannels.find((c) => c.label === 'p2p-data')!;
    dataChannel.simulateOpen();

    const dummyChunk = new ArrayBuffer(1024);

    // Saturate buffer
    dataChannel.bufferedAmount = 600 * 1024;

    const sendPromise = service.sendChunk(dummyChunk);

    // Channel closes abruptly while sendChunk is waiting
    dataChannel.close();

    await expect(sendPromise).rejects.toThrow('WebRTC data channel is not open');
  });

  it('FE-RTC-09: waitForBufferedAmountZero resolves when buffer drains or throws on timeout', async () => {
    await service.startPair(true);

    const dataChannel = mockPc.createdChannels.find((c) => c.label === 'p2p-data')!;
    dataChannel.simulateOpen();

    // Case 1: Immediately resolved if 0
    dataChannel.bufferedAmount = 0;
    await expect(service.waitForBufferedAmountZero(1000)).resolves.toBeUndefined();

    // Case 2: Resolves after drain
    dataChannel.bufferedAmount = 100 * 1024;
    const drainPromise = service.waitForBufferedAmountZero(1000);
    setTimeout(() => {
      dataChannel.bufferedAmount = 0;
    }, 60);
    await expect(drainPromise).resolves.toBeUndefined();

    // Case 3: Rejects on timeout if buffer never drains
    dataChannel.bufferedAmount = 200 * 1024;
    await expect(service.waitForBufferedAmountZero(100)).rejects.toThrow(
      'Timeout waiting for data channel buffer to drain'
    );
  });

  describe('connection attempts', () => {
    const signal = (body: unknown) => (service as any).handleRemoteSignal(body) as Promise<void>;
    const offer = (attempt?: number) => signal({ signalType: 'offer', payload: { type: 'offer', sdp: 'remote', attempt } });
    const answer = (attempt?: number) => signal({ signalType: 'answer', payload: { type: 'answer', sdp: 'remote', attempt } });
    const candidate = (attempt?: number) =>
      signal({ signalType: 'ice-candidate', payload: { candidate: 'candidate:1', sdpMid: '0', sdpMLineIndex: 0, attempt } });
    let send: MockInstance<typeof signalingService.send>;

    beforeEach(() => {
      send = vi.spyOn(signalingService, 'send').mockImplementation(() => true);
    });

    const openChannels = () => {
      const [control, data] = mockPc.createdChannels;
      control.simulateOpen();
      data.simulateOpen();
      return { control, data };
    };

    it('FE-RTC-15: late events and chunks of a closed connection reach no listener', async () => {
      const listener = vi.fn();
      service.onBinaryChunk(listener);
      service.onControlMessage(listener);
      service.onStateChange(listener);
      service.onChannelsClosed(listener);
      await service.startPair(true);
      const old = mockPc;
      const { control, data } = openChannels();

      service.closeConnection();
      data.simulateMessage(new ArrayBuffer(4));
      control.simulateMessage(JSON.stringify({ type: 'transfer_resume', offerId: 'o' }));
      data.close();
      old.simulateConnectionState('failed');

      expect(listener).not.toHaveBeenCalled();
    });

    it('FE-RTC-16: reports once when both channels are open, and when one closes unexpectedly', async () => {
      const opened = vi.fn();
      const closed = vi.fn();
      service.onChannelsOpen(opened);
      service.onChannelsClosed(closed);
      await service.startPair(true);
      const [control, data] = mockPc.createdChannels;

      control.simulateOpen();
      expect(opened).not.toHaveBeenCalled();
      data.simulateOpen();
      expect(opened).toHaveBeenCalledTimes(1);

      control.close();
      expect(closed).toHaveBeenCalledTimes(1);
    });

    it('FE-RTC-17: a late answer and a late candidate do not touch the current attempt', async () => {
      await service.startPair(true);
      await service.reconnect();
      expect(send).toHaveBeenLastCalledWith(
        expect.objectContaining({ signalType: 'offer', payload: expect.objectContaining({ attempt: 2 }) })
      );

      await answer(1);
      await answer();
      await candidate(1);
      expect(mockPc.setRemoteDescription).not.toHaveBeenCalled();
      expect((service as any).pendingCandidates).toEqual([]);

      await answer(2);
      await candidate(2);
      expect(mockPc.setRemoteDescription).toHaveBeenCalledTimes(1);
      expect(mockPc.addIceCandidate).toHaveBeenCalledTimes(1);
    });

    it('FE-RTC-18: an offer received while the connection still looks connected replaces it', async () => {
      await service.startPair(false);
      await offer(1);
      const first = mockPc;
      first.simulateConnectionState('connected');

      await offer(2);

      expect(mockPc).not.toBe(first);
      expect(first.close).toHaveBeenCalled();
      expect(mockPc.setRemoteDescription).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenLastCalledWith({
        type: 'signal',
        signalType: 'answer',
        payload: { type: 'answer', sdp: 'mock-answer-sdp', attempt: 2 },
      });
    });

    it('FE-RTC-19: an offer starts a connection after closeConnection, but not after close', async () => {
      await service.startPair(false);
      await offer(1);
      service.closeConnection();
      await offer(2);
      expect(globalThis.RTCPeerConnection).toHaveBeenCalledTimes(2);

      service.close();
      await offer(3);
      expect(globalThis.RTCPeerConnection).toHaveBeenCalledTimes(2);
    });

    it('FE-RTC-20: a description that fails on a replaced connection reports no error', async () => {
      const onError = vi.fn();
      service.onError(onError);
      await service.startPair(false);
      let rejectDescription: (err: Error) => void = () => {};
      mockPc.setRemoteDescription.mockReturnValueOnce(new Promise((_, reject) => (rejectDescription = reject)));
      const first = offer(1);
      await offer(2);

      rejectDescription(new Error('closed'));
      await first;

      expect(onError).not.toHaveBeenCalled();
    });

    it('FE-RTC-21: signals without an attempt number belong to the first attempt', async () => {
      await service.startPair(true);
      await answer();
      expect(mockPc.setRemoteDescription).toHaveBeenCalledTimes(1);
    });
  });
});
