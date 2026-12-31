# Proposal

## Why

The alias belongs to the WebSocket, so every reconnection assigns a new one. On a phone, sharing the pairing link through another app suspends the tab and drops the socket. The user comes back with a different alias, and the link they have just sent no longer works.

## What Changes

- The server sends a random token with each alias and remembers both. A client that reconnects with a valid token keeps its alias.
- A token is valid while its owner is connected and for one hour after it disconnects, but never for more than 12 hours from when the alias was assigned. After that, the next reconnection gets a new alias and a new token: an alias is temporary and belongs to nobody.
- The client reconnects at once when its tab becomes visible, instead of waiting for the backoff delay.
- While its token is valid, an alias is reserved: nobody else gets it, even if its owner is away.
- A valid token replaces an older connection that still holds the alias.
- The server closes a connection that spends one hour unpaired and without activity. The client reconnects only when its tab is visible.

Pairings and transfers still end when the socket closes. Pairing requests are not held for a peer that is away.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `signaling-presence`: alias kept across reconnections, immediate reconnection on return, replaced connections, and closing of unresponsive and idle connections.

## Impact

- Backend: `main.py`, `manager.py`, `schemas.py`, `limits.py` and a new `alias_registry.py`. No new dependency and no new environment variable.
- Frontend: `signaling.service.ts`, `useConnectionStore.ts`, `signaling.types.ts`, `translations.ts` and a new `aliasSession.ts`.
- Protocol: new `resume_alias` message, new `aliasToken` field in `welcome`, new close codes 4001 and 4002.
- Docs: `docs/WEBSOCKET_PROTOCOL.md`, `docs/ARCHITECTURE.md`, `docs/BACKLOG.md`, `CLAUDE.md`.
- Privacy: an alias can be recognized for longer than one connection.
