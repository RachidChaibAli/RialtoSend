# Proposal

## Why

The 2026-12-29 security audit (`docs/AUDIT.md`, section 8) found no limits anywhere on the signaling path. There is no connection, message-rate or time limit, and the `/ws` handshake does not check `Origin`. One machine can exhaust the `t3.micro` with about 1,000 sockets, any website can open sockets from its visitors' browsers, guessable aliases can be scanned to spam pairing prompts, and a pending request can hold a victim busy forever. This change fixes every code-side item (SEC1-SEC7, SEC9, SEC11-SEC14). AWS account changes are out of scope.

## What Changes

- **nginx (edge):**
  - Rejects `/ws` handshakes whose `Origin` is not the site's own origin.
  - Limits concurrent WebSockets and handshake rate per client IP, and applies a general request rate limit.
  - Raises its connection capacity and shortens client timeouts against slow-header attacks.
  - Sends `Strict-Transport-Security`.
- **Signaling server:**
  - Caps total sessions.
  - Rate-limits messages per connection: `request_pair` gets a `RATE_LIMITED` error, and a sustained flood or repeated invalid messages close the socket with code 1008.
  - **BREAKING (protocol):** closes the connection (1009) for frames over 64 KiB instead of replying `INVALID_MESSAGE` to them.
  - Stops logging rejected message content.
- **Pairing:**
  - A pending request expires after 60 s, and both sides receive `pair_rejected` with `reason: "timeout"`.
  - A peer that stops reading its socket no longer blocks the clients that send to it.
- **Aliases:**
  - **BREAKING (user-visible format):** they become `Adjective Noun#NNNNNN`, with six digits drawn from a CSPRNG instead of four from `random`.
- **`/health`:** returns only `{"status": "ok"}` (no `active_clients`) and is rate-limited at the edge.
- **Containers:**
  - Memory and process limits, `cap_drop: [ALL]`, `no-new-privileges`, and read-only root filesystems where the service allows it.
  - The backend runs as a non-root user.
- **Client:**
  - Validates every control message from the peer at runtime and rejects an offer that is malformed or over the limits (file count, name length, sizes) without prompting.
  - The sender refuses to offer a selection over the same limits.
  - Shows new errors for rate limiting, a busy server and a timed-out request.

## Capabilities

### New Capabilities
- `edge-protection`: what the public HTTPS edge (nginx) enforces before traffic reaches the signaling server: origin check on the WebSocket handshake, per-IP connection and request limits, client timeouts, HSTS and the health endpoint's exposure.

### Modified Capabilities
- `signaling-presence`:
  - Session identity: the alias format changes and the alias comes from a CSPRNG.
  - Message validation: oversized frames close the connection.
  - New: a session cap and per-connection rate limits.
  - The client shows new errors for these cases.
- `peer-pairing`:
  - New: pending requests expire after 60 s.
  - New: `request_pair` is rate-limited.
  - New: relaying to a slow peer does not block the sender.
- `file-transfer`: new requirement to validate control messages from the peer, with limits on offers.

## Impact

- **Code:**
  - Backend: `backend/src/backend/{main,manager,names,schemas}.py`, new `backend/src/backend/limits.py`, `backend/Dockerfile`, `backend/tests/*`.
  - nginx: `frontend/nginx/default.conf`, `security-headers.conf`, a new `frontend/nginx/nginx.conf`, `frontend/Dockerfile`.
  - Compose: `docker-compose.yml`, `deploy/compose.prod.yml`.
  - Frontend: `services/signaling.service.ts`, `services/webrtc.service.ts`, `stores/useConnectionStore.ts`, `stores/useTransferStore.ts`, `types/signaling.types.ts`, `types/transfer.types.ts`, new `services/controlMessage.ts`, `i18n/translations.ts`, `tests/*`.
- **Protocol:** `docs/WEBSOCKET_PROTOCOL.md`:
  - New error code `RATE_LIMITED`.
  - Optional `reason` on `pair_rejected`.
  - Close codes 1008, 1009 and 1013.
  - Offer limits.
- **Compatibility:**
  - An old client still pairs with a new server. It shows a generic error for `RATE_LIMITED` and treats a timeout like a decline.
  - Aliases get two more digits, so users must type the new form.
  - The receiver's offer validation accepts offers from the current sender.
- **Operations:** a user behind carrier-grade NAT shares the per-IP limits with others on the same IP; the limits are sized for that. `docs/DEPLOYMENT.md` gains a section on the limits.
- **No new dependencies.** No change to the direct-P2P or no-file-bytes invariants.
