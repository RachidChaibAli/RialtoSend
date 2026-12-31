/**
 * Port prediction for symmetric NATs (see openspec/specs/webrtc-channel).
 * A symmetric NAT opens a new public port per destination, usually close to the ports
 * that STUN discovered, so the ports around those are worth trying.
 */
const PORT_RADIUS = 10;
export const MAX_PREDICTED_CANDIDATES = 64;
const MIN_PORT = 1024;
const MAX_PORT = 65535;

// Positions in "candidate:<foundation> <component> <protocol> <priority> <address> <port> typ <type> ..."
const PROTOCOL = 2;
const PRIORITY = 3;
const ADDRESS = 4;
const PORT = 5;
const TYPE = 7;

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

interface AddressPorts {
  discovered: Set<number>;
  tried: Set<number>;
}

/** Tracks the remote candidates of one connection. Use a new instance per connection. */
export class PortPredictor {
  private addresses = new Map<string, AddressPorts>();
  private predictedCount = 0;

  /** Records a remote candidate and returns the extra candidates it makes worth trying. */
  predict(init: RTCIceCandidateInit): RTCIceCandidateInit[] {
    const fields = init.candidate?.split(' ') ?? [];
    const address = fields[ADDRESS] ?? '';
    const port = Number(fields[PORT]);
    if (
      fields[PROTOCOL]?.toLowerCase() !== 'udp' ||
      fields[TYPE] !== 'srflx' ||
      !IPV4.test(address) ||
      !Number.isInteger(port)
    ) {
      return [];
    }

    const ports = this.addresses.get(address) ?? { discovered: new Set<number>(), tried: new Set<number>() };
    this.addresses.set(address, ports);
    if (ports.discovered.has(port)) return [];
    ports.discovered.add(port);
    ports.tried.add(port);

    // One port for every STUN server: not a symmetric NAT.
    if (ports.discovered.size < 2) return [];

    // The second port reveals the symmetric NAT, so the first one is expanded then too.
    const centers = ports.discovered.size === 2 ? [...ports.discovered] : [port];
    const predicted: RTCIceCandidateInit[] = [];
    for (const center of centers) {
      for (let distance = 1; distance <= PORT_RADIUS; distance++) {
        for (const candidatePort of [center + distance, center - distance]) {
          if (this.predictedCount >= MAX_PREDICTED_CANDIDATES) return predicted;
          if (candidatePort < MIN_PORT || candidatePort > MAX_PORT || ports.tried.has(candidatePort)) continue;
          ports.tried.add(candidatePort);

          const next = [...fields];
          next[PORT] = String(candidatePort);
          // Far below any priority a browser assigns, and still above zero.
          next[PRIORITY] = String(MAX_PREDICTED_CANDIDATES - this.predictedCount);
          this.predictedCount++;
          predicted.push({ ...init, candidate: next.join(' ') });
        }
      }
    }
    return predicted;
  }
}
