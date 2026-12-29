# Tasks

Verification commands:
- From the repo root: `backend/.venv/bin/pytest backend/tests` and `backend/.venv/bin/ruff check backend`.
- From `frontend/`: `npx tsc -b`, `npm run lint` and `npx vitest run`.
- Full stack: `docker compose build && docker compose up -d`, then the checks against `https://localhost`.

## 1. Backend limits and identity

- [x] 1.1 Add `backend/src/backend/limits.py` with the constants from design.md and a `TokenBucket(rate, burst, clock)`. Add `ErrorCode.RATE_LIMITED` and an optional `reason: Literal["timeout"]` on `PairRejectedMessage` in `schemas.py`. Verify with `test_limits.py`, using a fake clock: the burst is honoured, refill happens at the rate, and nothing is taken when the bucket is empty.
- [x] 1.2 Generate aliases with `secrets`, in the form `Adjective Noun#NNNNNN`. Verify with a test that 1,000 generated names match `^[A-Za-z]+ [A-Za-z]+#\d{6}$`.
- [x] 1.3 `/health` returns only `{"status": "ok"}`. Verify by updating the assertion in `test_websocket.py`.
- [x] 1.4 Receive loop:
  - frames over 64 KiB close with 1009;
  - the message bucket closes with 1008;
  - invalid messages reply `INVALID_MESSAGE` until the invalid bucket is empty, then close with 1008;
  - errors are logged with `include_input=False`.

  Add `--ws-max-size 65536` to the Dockerfile `CMD` and to `main()`. Verify with tests for the spec scenarios: oversized payload, ICE burst of 40 relayed, message flood closed with 1008, and 11 malformed messages.
- [x] 1.5 Session cap: when `MAX_SESSIONS` is reached, accept and close with 1013 before `welcome`. Verify with a test that patches the cap to 1.

## 2. Pairing timeout, rate limit and slow peers

- [x] 2.1 Outbound queue and writer task per session, with a non-blocking `send_json`, a close with 1008 on `QueueFull`, and the writer cancelled on disconnect. Route `welcome` and errors through it. Verify that the whole existing suite still passes, plus a test where a fake socket never drains and its partner gets `peer_disconnected` once the queue is full.
- [x] 2.2 Per-connection `request_pair` bucket replying `RATE_LIMITED` without changing state. Verify with a test: the sixth request within a minute gets `RATE_LIMITED`, and the target receives only the first five `incoming_request`s.
- [x] 2.3 Pending-request timer on both sessions, cancelled on accept, reject, leave and disconnect. On expiry, `pair_rejected` with `reason: "timeout"` goes to both sides. Verify with tests that patch the timeout to about 0.1 s: expiry resets both sides, and an accept before the timeout means no later `pair_rejected`.
- [x] 2.4 Update `docs/WEBSOCKET_PROTOCOL.md` (`RATE_LIMITED`, `reason`, close codes 1008, 1009 and 1013, the alias format) and `docs/ARCHITECTURE.md` (pairing timeout in the diagram). Verify that every new code and field appears in the message catalog.

## 3. Frontend: protocol errors and control-message validation

- [x] 3.1 Add `RATE_LIMITED` to `ErrorCode` and `reason?: 'timeout' | null` to `pair_rejected` in `types/signaling.types.ts`. Add `onClose(listener)` with the close code to `signaling.service.ts`. Add the es and en strings `rateLimited`, `serverBusy`, `requestTimedOut`, `invalidOffer` and `tooManyFiles` to `translations.ts`. Verify that `npx tsc -b` passes.
- [x] 3.2 Connection store mappings:
  - `RATE_LIMITED` → `rateLimited`;
  - close codes 1008 → `rateLimited`, 1013 → `serverBusy`, 1009 → `invalidMessage`;
  - `pair_rejected` with a timeout → `requestTimedOut` on the requester and on the target, closing the target's prompt.

  Verify with `connection.store.spec.ts` tests for each mapping.
- [x] 3.3 Add `services/controlMessage.ts` with `parseControlMessage`, `checkOfferLimits`, `MAX_FILES_PER_OFFER` and `MAX_FILE_NAME_LENGTH`, and use it on the control channel in `webrtc.service.ts`. Verify with `control.message.spec.ts`: each valid message type parses, and a missing field, a wrong type, an unknown `type` and non-JSON all return `null`; cover the limits at 10000 and 10001 files, a 1025-character name, a negative or fractional size, and a wrong `totalBytes`.
- [x] 3.4 `useTransferStore`:
  - the receiver rejects an offer outside the limits with `code: 'invalid_offer'` and no prompt, and shows `invalidOffer`;
  - the sender maps that code to `invalidOffer`;
  - the sender refuses a selection over `MAX_FILES_PER_OFFER` with `tooManyFiles` and sends nothing.

  Add `'invalid_offer'` to `TransferStopCode`. Verify with `transfer.store.spec.ts` tests for the three spec scenarios.

## 4. Edge (nginx)

- [x] 4.1 Add `frontend/nginx/nginx.conf` (the image default plus `worker_rlimit_nofile 16384` and `worker_connections 8192`) and copy it in `frontend/Dockerfile`. Verify that `docker compose run --rm frontend nginx -T` shows those values.
- [x] 4.2 In `default.conf`:
  - the limit zones and 429 status codes;
  - on `/ws`: the `Origin` check, `limit_conn`, and `limit_req` on the handshake zone;
  - on `/health`: `limit_req` on the health zone;
  - on the assets and the SPA: the general zone;
  - in the `server` blocks: client timeouts, `keepalive_timeout` and `client_max_body_size`;
  - the ACME location stays unlimited.

  Verify against `docker compose up`:
  - `curl -k -i` with `Origin: https://evil.example` and with no `Origin` on `/ws` gets 403, while `Origin: https://localhost` gets 101;
  - 11 parallel sockets from one host: the 11th gets 429;
  - a loop on `/health` gets 429 after the burst;
  - the app loads and transfers a file between two tabs.
- [x] 4.3 Add `Strict-Transport-Security "max-age=300"` to `security-headers.conf`. Verify that `curl -k -I https://localhost/` and `/assets/<file>` both include it.

## 5. Containers

- [x] 5.1 Backend Dockerfile: `USER 10001` and `PYTHONDONTWRITEBYTECODE=1`. Verify that `docker compose exec backend id -u` prints `10001` and that `/health` answers.
- [x] 5.2 In `docker-compose.yml` and `deploy/compose.prod.yml`, add to each service:
  - `read_only` and `tmpfs`;
  - `cap_drop` and `cap_add`;
  - `security_opt: [no-new-privileges:true]`;
  - `mem_limit`;
  - `pids_limit`;
  - nginx's `ulimits.nofile`.

  Use the values from design.md. Verify that `docker compose up -d` starts healthy, nginx logs `tls: serving the certificate`, a transfer between two tabs works, and `docker inspect` shows the limits. If nginx cannot run read-only, drop `read_only` for that service and record why.
- [x] 5.3 Document the limits and how to tune them in `docs/DEPLOYMENT.md`: where each value lives, how 429s show in the nginx access log, and the carrier-grade NAT trade-off. Mark SEC1-SEC7, SEC9 and SEC11-SEC14 as Fixed in `docs/AUDIT.md`, remove the matching items from `docs/BACKLOG.md`, and add a backlog item to raise HSTS to one year. Verify that the docs match the configured values.

## 6. Integration

- [x] 6.1 Run the full check list: pytest, ruff, `tsc -b`, lint, vitest, the TURN grep, `docker compose build` with the bundle under 250 kB gzip, and a manual pairing and transfer through `https://localhost`. Verify that all of them pass.
- [x] 6.2 Run `openspec validate security-hardening --strict` and verify that it passes.

## Workflow follow-up

- After deploying, check `https://rialtosend.com` headers and the 403 on a foreign `Origin`, then archive the change.
- AWS changes (budget, alarms, CloudTrail, SEC3 and EBS public-access blocks) are a separate step outside this change.
