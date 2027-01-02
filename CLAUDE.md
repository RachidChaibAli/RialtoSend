# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Browser-to-browser file transfer over WebRTC data channels. A FastAPI WebSocket server handles presence, pairing and signaling only.

## Non-negotiable invariants (from openspec/config.yaml)

- Direct P2P only: STUN for discovery, never TURN or a relay fallback. If no direct route exists, the session fails explicitly.
- File bytes never reach the backend.
- Docker-first: servers and builds run via `docker compose`. On the host, run only static checks and isolated tests.
- Quality floor: no new `@ts-ignore`, `@ts-expect-error`, `eslint-disable`, `noqa` or `type: ignore`. No new `any` in store state, service contracts or public interfaces. No swallowed errors: WebRTC and WebSocket failures are logged and reach UI state. Frontend bundle stays under 250 kB gzip-compressed, the way nginx serves it.
- All code, comments and log messages in English (user-facing strings live in `i18n/translations.ts`).

## Commands

```bash
# Backend (host, from the repo root)
backend/.venv/bin/pytest backend/tests
backend/.venv/bin/pytest backend/tests/test_state_machine.py::test_be_tr_01_idle_request_pair_success
backend/.venv/bin/ruff check backend

# No TURN URLs anywhere (must print nothing)
grep -rniE "turns?:[a-z0-9]" frontend/src backend/src

# Frontend static checks and tests (host is fine: they are isolated)
cd frontend && npm ci
npx tsc -b
npm run lint
npx vitest run
npx vitest run tests/connection.store.spec.ts -t "FE-CON-01"

# Full build and run (Docker)
docker compose build
docker compose up -d     # https://localhost (nginx with a self-signed certificate)
```

The backend venv is managed with `uv` (`cd backend && uv sync`). The frontend dev server (`npm run dev`, port 5173, basic SSL) proxies `/ws` and `/health` to `localhost:8000`. Deployment to a public host (AWS EC2, certificates, env vars): `docs/DEPLOYMENT.md`. Open issues: `docs/BACKLOG.md`; audit history: `docs/AUDIT.md`.

## Architecture

### Source of truth
- `openspec/specs/<capability>/spec.md`: the expected behavior for signaling-presence, peer-pairing, webrtc-channel, file-transfer, storage-writer and ui-shell. Read the relevant spec before you change behavior. Behavior changes go through an OpenSpec change (`openspec/changes/`).
- `docs/WEBSOCKET_PROTOCOL.md`: the JSON message catalog for `/ws`. `docs/ARCHITECTURE.md`: the server-side state machine and the pairing sequence.

### Backend (`backend/src/backend/`)
- `main.py` is a single `/ws` endpoint. It sends `welcome` (with an `aliasToken`), then validates each message: 64 KB limit (close 1009), the per-connection rate limit (close 1008), then JSON, then a Pydantic discriminated union in `schemas.py`. It dispatches with `match` to `handle_*` functions. Invalid input gets an `error` reply and the socket stays open, until too many invalid messages close it. All abuse limits are in `limits.py`; per-IP limits are in nginx. Every server-to-client message goes through the session's outbound queue (`send_to`), never `websocket.send_json` directly, so a client that does not read never blocks a sender.
- `manager.py` keeps everything in memory: a `ClientSession` per socket, with state `idle | outgoing_request | incoming_request | paired` plus `pending_peer_id` and `paired_peer_id`. `ConnectionManager.find_peer` resolves a session ID or a case-insensitive display name.
- `alias_registry.py` keeps an alias reserved while its owner is connected and for one hour after it disconnects (at most 100,000, in memory). A token is never valid for more than 12 hours after the alias was assigned. `resume_alias` with the token moves the alias to the new connection and closes an older holder with 4001; recovering does not extend the 12 hours. Never log a token.
- When a paired socket is lost without a deliberate close (`DELIBERATE_CLOSE_CODES`), `hold_pair` keeps the session, marked `closed` and with a `hold_timer`, for 60 s (`PAIR_HOLD_S`). `resume_pair` with the `pairToken` from `pair_accepted` moves the alias and the pair to the new connection and sends `pair_resumed` to both clients; otherwise `pair_resume_failed`. `resume_alias` on a held session ends its pair. Never log a pair token.
- Dead sockets are dropped by the uvicorn ping (20 s interval and timeout, set in `limits.py` and the Dockerfile). `watch_idle` closes a session that is `idle` for one hour without activity (4002); paired sessions are never closed for this.
- Each pairing transition updates **both** sessions symmetrically. On `leave_pair`, a deliberate close or an expired hold, the other side gets `peer_disconnected` if the two were paired, or `pair_rejected` if the request was still pending.
- Tests use the in-process Starlette `TestClient` against the module-level `manager` and clear it in an autouse fixture.

### Frontend (`frontend/src/`)
There are three layers. Services are module singletons, Zustand stores orchestrate them, and components only read stores.
- `services/signaling.service.ts` handles the WebSocket. It always connects to `wss://<host>/ws` (a secure context is required) and reconnects with exponential backoff from 1 s to 30 s, or at once when the tab becomes visible (`reconnectNow`, called by the connection store; the `online` event does the same). It sends `resume_pair` first if it has a pair token (in memory only; the backoff is then at most 5 s), otherwise `resume_alias`, and hides the temporary alias; after 4002 a hidden tab waits until it is visible.
- `services/aliasSession.ts` keeps the alias token in `sessionStorage` and holds a Web Lock per alias, so a duplicated tab gets its own alias instead of taking the original's.
- `services/webrtc.service.ts` owns `RTCPeerConnection`. Setup/SDP failures go to `onError` listeners (the connection store leaves the pair, or only loses the attempt during a recovery). `reconnect` (initiator) and every offer after the first replace the connection; signals carry an `attempt` number and those of other attempts are ignored. `closeConnection` keeps the pair, `close` ends it; both detach the handlers first, so nothing of an old connection reaches a listener. The initiator, set by `pair_accepted.initiator`, creates two ordered channels: `p2p-control` carries JSON `ControlMessage`s and `p2p-data` carries binary chunks. ICE candidates that arrive early are queued. When the remote peer shows two or more ports on one public IPv4 address (symmetric NAT), `services/portPrediction.ts` adds the 10 ports on each side of each one (at most 64 per connection); this needs STUN servers on different IPs. Send backpressure pauses above 512 KB buffered and resumes below 256 KB. Chunks are at most `min(64 KiB, sctp.maxMessageSize)`.
- `services/storageWriter.ts` defines `IStorageWriter` (`writeChunk(offset, chunk)`). `OpfsWriter` writes each received file to the Origin Private File System at `incoming/<storageId>/<fileIndex>` through `services/opfs.worker.ts` (synchronous access handles; the main thread uses `services/opfsClient.ts`); writes are not throttled, because a data channel cannot be paused. `MemoryWriter` builds a Blob and triggers a download, and is used only when OPFS is unavailable (`services/storageSupport.ts` detects it, requests persistence and sweeps leftovers older than 24 h at startup). `services/fileExport.ts` copies a stored file to the destination chosen in the offer prompt (save dialog for one file, folder or one dialog per file for a batch) or downloads it from a disk-backed object URL and deletes it after `max(10 min, size / 20 MiB/s)`.
- `stores/useConnectionStore.ts` maps signaling messages to pair state and starts WebRTC. When the WebSocket drops after WebRTC has connected, it keeps the pair and its transfers until `pair_resumed` or `pair_resume_failed`; `dropPair` always forgets the pair token. When an established WebRTC connection is lost (6 s `disconnected`, `failed` or a closed channel) it keeps the pair, pauses the transfers and recovers: the initiator makes an attempt every 10 s, a socket silent for the first 10 s is replaced once (`replaceSocket`), and after 60 s it leaves the pair. A first connection that fails leaves the pair at once. `reconnecting` is set from the first `disconnected`; the UI reads `showReconnecting`, 1 s later. Errors are stored as keys of `translations.errors` (never as text) and translated at render time; `signalingService.send()` returns false when the socket is down and callers must surface that.
- `stores/useTransferStore.ts` runs the file-transfer protocol over the control channel: `file_offer`, then `file_accept` or `file_reject`, then sequential streaming with one chunk read ahead. Each binary chunk starts with a 12-byte header (`services/chunkHeader.ts`: `u32` file index, `u64` offset); the receiver ends the batch on a mismatch. `file_offer` and `file_accept` carry `protocolVersion` (`TRANSFER_PROTOCOL_VERSION`), and a mismatch rejects or cancels with `code: 'protocol_version'`. After the data buffer drains, the sender sends `file_complete{totalBytes}`. The receiver finalizes only when all bytes have arrived (15 s trailing timeout) and are stored, and replies `file_ack` before exporting: the file shows `saving` until the copy or download is done, and a cancel or failure later in the batch does not delete it. The sender marks a file completed only on `file_ack` with status `ok` (20 s timeout). `transfer_cancel` (per `offerId`) aborts either side. Any failure ends the whole batch on both sides; a full disk (`QuotaExceededError`) cancels with `code: 'disk_full'`. There is no space check before accepting: browsers report artificial quotas. File IDs are `offerId:index`. On a lost connection `pauseTransfers` aborts the send loop (`OutgoingOffer.run`) and stops the time limits; when both channels open again, `handleChannelsOpen` settles every open offer: the sender sends `transfer_resume`, repeats an unanswered `file_offer` or repeats a `transfer_cancel`, and the receiver answers `transfer_resume_ok` with its file index and offset (`receiverPosition`), after `transfer_resume_wait` every 3 s while it is storing a file. Either side fails the offer after 10 s without an answer. How each offer ended is remembered until the pair ends.
- Message types live in `types/signaling.types.ts` (must match `backend/src/backend/schemas.py`) and `types/transfer.types.ts`.
- i18n: `i18n/translations.ts` (es/en, `format()` for `{placeholders}`), with the choice persisted in `localStorage` under `p2p_app_language`.
- Logging: always use `utils/logger.ts`. Production logs only warn/error (debug output contains IP addresses); `localStorage.setItem('p2p_debug', '1')` enables full logs.
- Pairing links: `utils/aliasLink.ts` builds and parses `https://<host>/Adjective-Noun#NNNNNN`. The identity card shares it; `ConnectForm` prefills the alias from it, resets the URL to `/` and never sends the request by itself.
- UI: prompts use `components/ui/Modal.tsx` (native `<dialog>`); progress uses `<progress class="transfer-progress">`.

### Deployment
nginx in the frontend image (`frontend/nginx/default.conf`) serves `dist/`, terminates HTTPS, sets the CSP and security headers (`frontend/nginx/security-headers.conf`), and proxies `/ws` and `/health` to `backend:8000`. A CSP change is needed for any new external origin. TLS: `frontend/nginx/40-tls-certificate.sh` generates a self-signed certificate at startup and switches to the Let's Encrypt certificate (and reloads nginx) once the `certbot` service in `deploy/compose.prod.yml` obtains or renews it for `SITE_ADDRESS`. The backend port is only exposed inside the compose network; run one backend instance (state is in memory).

CI/CD: `.github/workflows/ci-cd.yml` runs backend and frontend checks plus the no-TURN grep on every PR. On push to `master` it assumes the IAM role `rialtosend-github-deploy` through GitHub OIDC (`production` environment variables, no secrets), pushes images to ECR `rialtosend/{backend,frontend}` (`sha-<commit>`, `latest`) and deploys `deploy/compose.prod.yml` to `/opt/rialtosend` on EC2 with an SSM `AWS-RunShellScript` command (no SSH), followed by a `/health` smoke test. IAM policies live in `deploy/iam/`.

## Frontend conventions (`.agents/rules/`)
- React 19: pass `ref` as a prop (no `forwardRef`), use explicit imports, write conditional JSX as `cond ? <X/> : null` instead of `&&`, use stable keys, and clean up effects.
- Tailwind v4: configured in CSS (no `tailwind.config`), use `cn()` from `utils/cn.ts` for conditional classes, no inline styles.
- TypeScript: strict typing.
