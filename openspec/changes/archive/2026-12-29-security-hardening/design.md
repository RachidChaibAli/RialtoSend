# Design

## Context

See proposal.md (Why) and the audit items SEC1-SEC14 in `docs/AUDIT.md`. Constraints that shape the approach:

- **One backend process holds all state in memory**, behind one nginx on a `t3.micro` (2 vCPU, 1 GiB RAM, Standard CPU credits).
- **The backend sees every client as the nginx container.** Uvicorn ignores `X-Forwarded-For` from it (SEC11), so any per-IP decision has to be made in nginx.
- **Local development bypasses nginx.** The Vite dev server proxies `/ws` straight to the backend, so edge rules do not run in development.
- **The frontend already copes with a lost socket.** It reconnects with backoff and maps server error codes to `translations.errors` keys. It does not look at close codes yet.
- **Backend tests use Starlette's `TestClient`.** It does not go through uvicorn, so uvicorn options such as `ws_max_size` are not exercised by tests.

## Goals / Non-Goals

**Goals:**
- Every limit lives in one place per layer: nginx config, `backend/src/backend/limits.py`, and the frontend offer limits.
- Each limit is covered by a test or a documented manual check.
- No new runtime dependencies.

**Non-Goals:**
- AWS changes: alarms, budget, CloudTrail, SEC3 and EBS public-access blocks.
- A CDN or proxy in front of the instance (SEC8 is deferred).
- Per-IP limits inside the backend.
- Authentication.
- Restoring a pair after a reconnection.

## Decisions

### Edge (nginx)
- **Origin check:**
  - In `location = /ws`: `set $expected_origin "https://$host"; if ($http_origin != $expected_origin) { return 403; }`. An `if` that only returns is safe in nginx.
  - Comparing against `$host` works for production and for `https://localhost` without templating. A browser cannot send an `Origin` and a `Host` that disagree with the page it runs on, which is the threat here (SEC2). A non-browser client can forge both, and the per-IP limits cover that case.
  - Alternative rejected: a fixed `SITE_ADDRESS` through `envsubst` templates. It means another moving part, and local runs would need a different value.
- **Limit zones** at the top of `default.conf`, which is included in the `http` context:
  - `limit_conn_zone $binary_remote_addr zone=ws_conn:10m`.
  - `limit_req_zone` zones: `ws_handshake` at 30r/m, `general` at 20r/s and `health` at 1r/s.
  - Bursts with `nodelay`, as in the spec.
  - `limit_req_status 429` and `limit_conn_status 429`.
  - `/.well-known/acme-challenge/` on port 80 stays unlimited, so certificate renewal cannot be rate-limited by an attack.
- **Connection capacity:**
  - Main context: a new `frontend/nginx/nginx.conf` (the image default plus `worker_rlimit_nofile 16384` and `worker_connections 8192`), copied over `/etc/nginx/nginx.conf`.
  - Compose: `ulimits.nofile: 65536`, so the limit is explicit.
  - Each proxied WebSocket costs two connections. With 2 workers that is about 8,000 sockets, well above the backend's session cap. Under a flood, the backend cap and the per-IP limits fail first, not nginx.
- **Timeouts and body size:**
  - `client_header_timeout 10s`, `client_body_timeout 10s` and `send_timeout 10s`.
  - `keepalive_timeout 30s`.
  - `client_max_body_size 16k`. The app never sends request bodies.
  - The 1 h read and send timeouts on `/ws` stay as they are: uvicorn pings every 20 s, so a live socket is never idle that long.
- **HSTS:**
  - `Strict-Transport-Security "max-age=300" always` in `security-headers.conf`.
  - A 5-minute max-age makes a mistake easy to reverse. Raising it to a year, and deciding on `includeSubDomains` and `preload`, is a follow-up once production has run with it.
  - Browsers ignore the header over a connection with certificate errors (RFC 6797 §8.1), so the self-signed `localhost` setup does not pin anything.
- **`/health`:** uses the `health` zone. The compose healthcheck calls the backend directly and is not affected. The CI smoke test calls every 10 s, within the limit.

### Backend
- **`limits.py`:**
  - All constants:
    - `MAX_SESSIONS = 2000`.
    - Message bucket: 30/s with a burst of 100.
    - Invalid-message bucket: 1/s with a burst of 10.
    - `request_pair` bucket: 5/min with a burst of 5.
    - `PAIR_REQUEST_TIMEOUT_S = 60`.
    - `OUTBOUND_QUEUE_MAX = 256`.
  - A small `TokenBucket(rate, burst, clock=time.monotonic)` with `try_take()`. The injectable clock makes tests deterministic.
  - Alternative rejected: `slowapi` or `limits`. Those are HTTP-oriented and add a dependency for about 20 lines of code.
- **Receive loop order:**
  1. Size check: close with 1009.
  2. Message bucket: close with 1008.
  3. JSON and schema parsing. A failure takes from the invalid bucket (close with 1008 when it is empty), otherwise replies `INVALID_MESSAGE`.
  4. Dispatch. `request_pair` takes from its own bucket first and replies `RATE_LIMITED` when it is empty.

  Uvicorn also gets `--ws-max-size 65536` in the Dockerfile `CMD` and in `main()`. It drops oversized frames before they are buffered (SEC6). The in-app check stays, so the behavior is identical, and testable, without uvicorn.
- **Session cap:** checked before `register`. The server accepts and then closes with 1013. Refusing the handshake would reach the browser only as close code 1006, so the client could not tell "busy" from "down".
- **Outbound queue per session (SEC14):**
  - `ClientSession` gains an `asyncio.Queue(maxsize=OUTBOUND_QUEUE_MAX)` and a writer task started at registration.
  - `ConnectionManager.send_json` becomes a non-blocking `put_nowait`. On `QueueFull` it schedules a close of the slow socket with 1008 and returns `False`.
  - All server-to-client messages go through the queue, `welcome` and errors included, so their order is kept.
  - The writer task is cancelled in `handle_disconnect`.
  - Alternative rejected: wrapping `send_json` in `asyncio.wait_for`. It still blocks the sender for the whole timeout.
- **Pairing timeout:**
  - `handle_request_pair` stores an `asyncio.TimerHandle` (`loop.call_later`) on both sessions. It is cancelled wherever the pair leaves the pending state: accept, reject, leave and disconnect, through one helper called from `reset()` and `set_paired()`.
  - On expiry, both sessions are reset and both receive `pair_rejected` with `reason: "timeout"`.
  - `PairRejectedMessage` gains `reason: Literal["timeout"] | None = None`.
  - Tests set `PAIR_REQUEST_TIMEOUT_S` to a fraction of a second.
- **Aliases:** `secrets.choice` and `secrets.randbelow(10**6)` formatted as `%06d`. The collision loop in `websocket_endpoint` stays.
- **Logging:** `val_err.errors(include_input=False)`, and one warning per connection closed for abuse.
- **`/health`:** returns `{"status": "ok"}`.
- **New error code:** `ErrorCode.RATE_LIMITED`, mirrored in `types/signaling.types.ts`.

### Containers (both compose files)
- **backend:**
  - Dockerfile: `USER 10001` and `PYTHONDONTWRITEBYTECODE=1`.
  - Compose: `read_only: true`, `tmpfs: /tmp`, `cap_drop: [ALL]`, `security_opt: [no-new-privileges:true]`, `mem_limit: 256m`, `pids_limit: 64`.
- **frontend (nginx):**
  - Compose: `cap_drop: [ALL]` plus `cap_add: [CHOWN, SETUID, SETGID, NET_BIND_SERVICE]`, `no-new-privileges`, `mem_limit: 128m`, `pids_limit: 64`.
  - `read_only: true` with tmpfs mounts on `/var/cache/nginx`, `/var/run`, `/tmp` and `/etc/nginx/ssl`. `40-tls-certificate.sh` rewrites that directory at every start, so tmpfs is correct.
  - If an entrypoint script needs another writable path, it gets a tmpfs. If that proves impossible, `read_only` is dropped for this service and the reason is written into `DEPLOYMENT.md`.
- **certbot (production only):** `cap_drop: [ALL]`, `no-new-privileges`, `mem_limit: 192m`, `pids_limit: 64`, and tmpfs on `/var/lib/letsencrypt` and `/var/log/letsencrypt`.

  The memory limits leave about 400 MB of the 1 GiB for the OS and Docker. An attack now ends in a backend OOM and a restart, not a stalled host.

### Frontend
- **`services/controlMessage.ts`:**
  - Hand-written type guards: `parseControlMessage(text): ControlMessage | null` and `checkOfferLimits(offer): boolean`, plus the constants `MAX_FILES_PER_OFFER = 10000` and `MAX_FILE_NAME_LENGTH = 1024`.
  - Alternative rejected: zod. It would add a dependency of about 13 kB gzip to the bundle budget for six message shapes.
  - `webrtc.service.ts` uses the parser on the control channel and logs anything it rejects at warn level.
  - `useTransferStore` calls `checkOfferLimits` before prompting and before sending.
  - `TransferStopCode` gains `'invalid_offer'`.
- **Close codes:**
  - The signaling service passes the close code to a new `onClose(listener)`. The connection store maps 1008 to `rateLimited`, 1013 to `serverBusy` and 1009 to `invalidMessage`. Reconnection is unchanged.
  - `RATE_LIMITED` maps to `rateLimited`.
  - `pair_rejected` with `reason: "timeout"` maps to `requestTimedOut` on both sides.
  - New keys in `translations.errors`, in es and en: `rateLimited`, `serverBusy`, `requestTimedOut`, `invalidOffer`, `tooManyFiles`.

## Risks / Trade-offs

- [Carrier-grade NAT puts many real users behind one IP, and they share 10 sockets and 30 handshakes per minute] → The values are generous for a small app and kept in one place. 429s show in the nginx access log, so tune from there.
- [A legitimate burst trips the message bucket] → A connection takes about 10 messages to pair, plus ICE candidates: a few dozen. A burst of 100 leaves wide margin, and a test sends 40 signals at once.
- [The 60 s timeout closes a prompt a slow user meant to accept] → The user requests again. 60 s is long for a prompt that is already on screen.
- [The longer alias is harder to type] → It is two more digits. Copy-to-clipboard already exists.
- [A read-only nginx breaks on an image update that writes elsewhere] → Compose up in CI-like local runs catches it. The fallback is documented.
- [Without a proxy in front, a flood from many IPs still exhausts the instance] → Accepted (SEC8 deferred). These limits stop single-source abuse and abuse through browsers.

## Migration Plan

- **Single deploy.** Everything ships in one push to `master`; nothing needs data migration.
- **Open tabs on the old frontend keep working:**
  - The longer alias works anywhere an alias is accepted.
  - `RATE_LIMITED` shows the generic error.
  - `reason` is ignored, so an old requester sees a timeout as a decline.
  - An old sender's offers pass the new validation.
- **Rollback:** re-run the deploy job of the previous run (previous `sha-` images). HSTS at 5 minutes means a rollback leaves no lasting pin.

## Open Questions

- The final HSTS max-age (one year), and whether to add `includeSubDomains` and `preload`. Decide after a week in production with the 5-minute value. This is tracked as a follow-up and does not change these specs.
- Per-IP limit values may need tuning after observing real 429s. Changing a number only touches config.
