# Proposal

## Why

A short network drop ends the whole transfer. File bytes travel directly between the browsers, but losing the signaling WebSocket on either side ends the pair at once, closes a direct connection that may still work and deletes the partial file.

## What Changes

- The server holds a pair for 60 seconds after one of its clients loses its socket, instead of ending it.
- Each paired client gets a secret pair token. A client that reconnects in time presents it and returns to the same pair with the same alias.
- While its socket is down, the client keeps the direct connection and its transfers. It ends the pair only if the direct connection is lost, the server no longer holds the pair, or the user leaves.
- A paired client reconnects sooner: at once when the browser reports that the network is back, and with at most 5 seconds between attempts.
- Leaving the pair, closing the tab and closes for abuse still end the pair at once.

This is the first of two changes. It covers drops that the direct connection survives. Rebuilding a lost direct connection, for example after moving from Wi-Fi to mobile data, and resuming from the last received byte are left for the second one.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `peer-pairing`: a pair survives a lost socket for a limited time and can be resumed with a token.
- `signaling-presence`: what the client keeps while disconnected, how soon it retries, and what happens to the peer of a replaced or unresponsive connection.
- `file-transfer`: a transfer continues while signaling is down.

## Impact

- Backend: `main.py`, `manager.py`, `schemas.py`, `limits.py`. No new dependency or environment variable.
- Frontend: `signaling.service.ts`, `useConnectionStore.ts`, `signaling.types.ts`.
- Protocol: new `resume_pair`, `pair_resumed` and `pair_resume_failed` messages, and a `pairToken` field in `pair_accepted`. The data channel protocol does not change.
- Docs: `docs/WEBSOCKET_PROTOCOL.md`, `docs/ARCHITECTURE.md`, `docs/BACKLOG.md`, `CLAUDE.md`.
