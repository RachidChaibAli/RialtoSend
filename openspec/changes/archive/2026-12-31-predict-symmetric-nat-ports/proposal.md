# Proposal

## Why

A phone on mobile data cannot connect to a laptop on home fiber. A port check on 2026-12-31 (4 rounds, 5 STUN servers with different IPs) found the cause: the mobile carrier uses a symmetric NAT, so the port that STUN discovers is not the port the phone uses towards the laptop. The laptop's NAT is not symmetric, and neither side has IPv6.

The carrier's ports are not random. They come in small groups (for example 49396-49403 and 11914-11923), so the real port is usually close to one that STUN already found. Trying the nearby ports can make a direct connection possible without a relay.

The current STUN list cannot reveal this. The three Google hosts resolve to one IP, and `openrelay.metered.ca` resolves to a reserved address (`192.0.2.1`) and does not answer, so only one destination works.

## What Changes

- Replace the STUN list with five servers on different IPs: Google, Cloudflare, Nextcloud, Sipgate and Twilio.
- When the remote peer shows two or more ports for the same public IPv4 address, also try the 10 ports on each side of every discovered port, up to 64 extra candidates per connection.
- Peers without that sign of a symmetric NAT connect exactly as before.

No TURN server or relay is added, and the signaling protocol does not change.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `webrtc-channel`: STUN servers must be distinct destinations, and nearby ports are tried when the remote NAT looks symmetric.

## Impact

- `frontend/src/services/webrtc.service.ts`: STUN list and handling of remote candidates.
- `frontend/src/services/portPrediction.ts` (new): candidate parsing and prediction.
- Tests: `frontend/tests/port.prediction.spec.ts` (new) and `frontend/tests/webrtc.service.spec.ts`.
- Docs: `CLAUDE.md`, `docs/DEPLOYMENT.md`, `docs/AUDIT.md` (SEC15), `frontend/README.md`.
- Privacy: five independent STUN operators see each user's public IP, instead of two.
