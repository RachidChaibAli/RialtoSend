import { describe, it, expect } from 'vitest';
import { MAX_PREDICTED_CANDIDATES, PortPredictor } from '../src/services/portPrediction';

const ADDRESS = '203.0.113.7';

function candidate(port: number, { address = ADDRESS, protocol = 'udp', type = 'srflx' } = {}): RTCIceCandidateInit {
  return {
    candidate: `candidate:842163049 1 ${protocol} 1677729535 ${address} ${port} typ ${type} raddr 0.0.0.0 rport 0 generation 0 ufrag abcd`,
    sdpMid: '0',
    sdpMLineIndex: 0,
  };
}

const field = (init: RTCIceCandidateInit, index: number) => Number(init.candidate?.split(' ')[index]);
const portOf = (init: RTCIceCandidateInit) => field(init, 5);
const priorityOf = (init: RTCIceCandidateInit) => field(init, 3);
const sorted = (values: number[]) => [...values].sort((a, b) => a - b);
const around = (port: number) =>
  Array.from({ length: 21 }, (_, i) => port - 10 + i).filter((value) => value !== port);

describe('Port prediction (FE-PRED)', () => {
  it('FE-PRED-01: a second port on the same address predicts 10 ports on each side of both', () => {
    const predictor = new PortPredictor();
    expect(predictor.predict(candidate(49396))).toEqual([]);

    const predicted = predictor.predict(candidate(51724));

    expect(sorted(predicted.map(portOf))).toEqual([...around(49396), ...around(51724)]);
  });

  it('FE-PRED-02: one port, repeated or on different addresses, predicts nothing', () => {
    const predictor = new PortPredictor();
    expect(predictor.predict(candidate(50000))).toEqual([]);
    expect(predictor.predict(candidate(50000))).toEqual([]);
    expect(predictor.predict(candidate(50001, { address: '203.0.113.8' }))).toEqual([]);
  });

  it('FE-PRED-03: close and later ports never repeat a port already tried', () => {
    const predictor = new PortPredictor();
    predictor.predict(candidate(50000));
    const first = predictor.predict(candidate(50004)).map(portOf);
    const later = predictor.predict(candidate(50020)).map(portOf);

    const all = [50000, 50004, 50020, ...first, ...later];
    expect(new Set(all).size).toBe(all.length);
    expect(sorted(first)).toEqual(
      Array.from({ length: 25 }, (_, i) => 49990 + i).filter((port) => port !== 50000 && port !== 50004)
    );
    expect(sorted(later)).toEqual(Array.from({ length: 16 }, (_, i) => 50015 + i).filter((port) => port !== 50020));
  });

  it('FE-PRED-04: predictions stay within 1024-65535', () => {
    const predictor = new PortPredictor();
    predictor.predict(candidate(1025));
    const ports = predictor.predict(candidate(65534)).map(portOf);

    expect(Math.min(...ports)).toBe(1024);
    expect(Math.max(...ports)).toBe(65535);
  });

  it('FE-PRED-05: a connection gets at most 64 predictions, nearest ports first', () => {
    const predictor = new PortPredictor();
    const predicted = [10000, 20000, 30000, 40000, 50000].flatMap((port) => predictor.predict(candidate(port)));

    expect(predicted).toHaveLength(MAX_PREDICTED_CANDIDATES);
    expect(predicted.slice(0, 4).map(portOf)).toEqual([10001, 9999, 10002, 9998]);
    expect(predicted.slice(60).map(portOf)).toEqual([40001, 39999, 40002, 39998]);
  });

  it('FE-PRED-06: predictions copy the candidate with a lower, positive priority', () => {
    const predictor = new PortPredictor();
    predictor.predict(candidate(50000));
    const predicted = predictor.predict(candidate(51000));

    expect(predicted[0]).toEqual({
      ...candidate(50001),
      candidate: candidate(50001).candidate?.replace('1677729535', '64'),
    });
    for (const init of predicted) {
      expect(priorityOf(init)).toBeGreaterThan(0);
      expect(priorityOf(init)).toBeLessThanOrEqual(MAX_PREDICTED_CANDIDATES);
    }
  });

  it('FE-PRED-07: host, TCP, IPv6 and malformed candidates are ignored', () => {
    const predictor = new PortPredictor();
    predictor.predict(candidate(50000));

    expect(predictor.predict(candidate(51000, { type: 'host' }))).toEqual([]);
    expect(predictor.predict(candidate(51000, { protocol: 'tcp' }))).toEqual([]);
    expect(predictor.predict(candidate(51000, { address: '2001:db8::1' }))).toEqual([]);
    expect(predictor.predict(candidate(52000, { address: '2001:db8::1' }))).toEqual([]);
    expect(predictor.predict({ candidate: '' })).toEqual([]);
    expect(predictor.predict({ candidate: 'candidate:1 1 UDP ...' })).toEqual([]);
    expect(predictor.predict({})).toEqual([]);
  });
});
