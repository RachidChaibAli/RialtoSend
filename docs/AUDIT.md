# Project audit

Audit started on 2026-12-16. Each item has a severity (**High**, **Med**, **Low**) and a status: **Fixed**, **Open** (tracked in [BACKLOG.md](BACKLOG.md)) or **Won't fix** (with a reason).

The OpenSpec specs were updated to match every behavior change listed as Fixed.

Verification after the fixes:
- `ruff check backend`: passes.
- `pytest backend/tests`: 30 passed.
- `tsc -b`: passes.
- `vitest`: 32 passed.
- `vite build`: 285 kB raw, 87 kB gzip.
- TURN grep: no matches.

`docker compose build` and `up` were verified locally: health check, 308 redirect, HTTP/2, CSP and cache headers, and the `wss` welcome message.

## 1. Documentation

| # | Sev | Item | Status |
|---|-----|------|--------|
| D1 | Med | `frontend/README.md` advertised room codes and resumable transfers. | Fixed: rewritten to match the code. |
| D2 | Med | The page title and on-screen subtitle claimed resumable transfers. | Fixed: title is now "P2P Transfer" and the subtitle was removed. |
| D3 | Low | `ARCHITECTURE.md` showed a pairing timeout that does not exist. | Fixed: diagram corrected. The timeout itself is in the backlog. |
| D4 | Low | `WEBSOCKET_PROTOCOL.md` did not say that the target also receives `pair_rejected` when the requester cancels. | Fixed. |
| D5 | Low | A comment said chunks go up to 256 KiB. | Fixed: the comment was rewritten and 64 KiB is now a named constant. |
| D6 | Low | The backend README was empty and the pyproject description was a placeholder. | Fixed. |
| D7 | Med | `package-lock.json` was out of sync with `package.json` (missing vitest, jsdom and plugin-basic-ssl), so `npm ci` failed and the Dockerfile had switched to `npm install`. | Fixed: lockfile regenerated, and the Dockerfile uses `npm ci` again. |
| D8 | Med | There was no deployment guide. | Fixed: added [DEPLOYMENT.md](DEPLOYMENT.md). |

## 2. Quality floor and project rules

| # | Sev | Item | Status |
|---|-----|------|--------|
| Q1 | Med | `ruff` errors in `test_state_machine.py`. | Fixed. |
| Q2 | Med | 18 uses of `any` or `@ts-expect-error` in `frontend/src`. | Fixed: typed signal payloads, error codes, stats and `showSaveFilePicker`. |
| Q3 | Med | Spanish log messages and comments in code. | Fixed. |
| Q4 | Low | Raw `console.log` calls bypassed the logger. | Fixed. |
| Q5 | Low | Pytest deprecation warning for `httpx`. | Open. |
| Q6 | Low | `*.tsbuildinfo` was not ignored. | Fixed. |
| Q7 | Low | Bundle is 285 kB raw against a 250 kB budget; 87 kB gzip. | Resolved: the budget measures gzip size, the way nginx serves it. |

## 3. Bugs

| # | Sev | Item | Status |
|---|-----|------|--------|
| B1 | High | Requesting a pair while the socket was down left the UI waiting forever. | Fixed: `send()` returns whether the message went out, and the UI shows "no connection to the server". |
| B2 | High | SDP and offer failures were only logged, so the UI kept claiming a connection. | Fixed: `webrtcService.onError` makes the client leave the pair and show `p2pFailed`. |
| B3 | Med | A save-dialog error other than cancel left the modal unresponsive. | Fixed: the error is shown inline and the user can retry or decline. |
| B4 | Med | Clipboard copy failed silently and used the deprecated `execCommand`. | Fixed: uses `navigator.clipboard` with a live status that reports success or failure. |
| B5 | Med | Errors were matched on English substrings, translated with the wrong default language and frozen at that language. | Fixed: errors are stored as keys mapped from server codes and translated at render time. |
| B6 | Med | The header showed "P2P active" before WebRTC had connected. | Fixed: the header follows `webrtcState`. |
| B7 | Low | The `connecting` status was dead code. | Fixed: the signaling service now emits it. |
| B8 | Low | "Available storage" showed the origin quota, not free disk space. | Fixed: removed. |
| B9 | Low | The drag highlight flickered over child elements. | Fixed. |
| B10 | High | A storage failure on completion still acknowledged `ok`. A chunk write failure never told the sender. A drain timeout was only logged. | Fixed: each case fails the file and notifies the peer. |
| B11 | — | Pairing requests do not time out on the server, and memory mode can exhaust the tab on very large files. | Partly fixed: pending requests expire after 60 s (SEC5). Memory mode is still open. |
| B12 | High | The sender always sent `senderName: 'You'`, so the receiver read "You wants to send you…". | Fixed. |
| B13 | Med | After a failure mid-batch, the remaining files stayed pending forever. | Fixed: a failure ends the batch on both sides. |
| B14 | Med | File IDs were built from name and size, so sending the same file twice overwrote the first entry. | Fixed: IDs are now `offerId:index`. |
| B15 | Med | The pairing prompt stayed open after the requester cancelled or disconnected. | Fixed. |
| B16 | Med | Cancelling used `fileId` as the `offerId` and did not reset the receiver. | Fixed: cancellation now works per offer and cleans up both sides. |
| B17 | Low | Receiving has no real backpressure on the data channel. | Open. |
| B18 | Med | With a slow disk, a fully received file could fail with "Incomplete transfer": bytes were counted only after the disk write, so the 15 s trailing timeout fired while the queue drained. | Fixed: bytes are counted on arrival, and finalizing still waits for the disk. |
| B19 | Med | `DirectDiskWriter.complete()` replaced the resolver of a `writeChunk` waiting for the drain, so that call (and its chunk) stayed pending forever. | Fixed: the resolvers are chained. |
| B20 | Med | Any connection loss wiped the transfer list, so neither side could see what had failed or completed. | Fixed: active transfers are marked failed and finished ones are kept. |
| B21 | Low | The offer prompt did not warn about specific large files that would be buffered in memory. | Fixed: it names each in-memory file above 1 GiB with its size. |
| B22 | Low | Memory mode peaks at about twice the file size when the `Blob` is built. | Open. |
| B23 | Low | An aborted disk transfer leaves an empty destination file. | Open. |
| B24 | Low | Losing the signaling socket ends a healthy P2P transfer. | Open. |

## 4. Spec gaps

| # | Sev | Item | Status |
|---|-----|------|--------|
| S1 | Med | There was no language selector, and `<html lang>` was hard-coded. | Fixed: a selector was added to the header and `lang` follows the active language. |
| S2 | Low | The offer prompt did not say that only the first file of a batch goes to disk. | Fixed. |

## 5. Security, deployment and operations

| # | Sev | Item | Status |
|---|-----|------|--------|
| O1 | Med | Production printed ICE candidates (IP addresses) and SDP, and exposed `window.__webrtcService`. | Fixed: production logs only warnings and errors. `localStorage.p2p_debug = '1'` enables full logs. |
| O2 | Med | The backend logged at DEBUG unconditionally. | Fixed: `LOG_LEVEL` defaults to `INFO`, and relayed signals log at DEBUG. |
| O3 | Low | CORS allowed `*`. | Fixed: the middleware was removed because everything is served from the same origin. |
| O4 | Low | The `backend` script ran with `reload=True`. | Fixed: reload is opt-in through `RELOAD`. |
| O5 | Low | `/api` was proxied but unused, `/health` was not reachable through nginx, and there was no healthcheck. | Fixed: `/health` is proxied and the backend has a compose healthcheck that gates the frontend. |
| O6 | Low | The `uv` image was not pinned. | Fixed: pinned to 0.12.13. |
| O7 | Low | The self-signed certificate was baked into the image at build time. | Fixed: nginx generates a self-signed fallback at startup (never in the image), and in production a certbot container obtains and renews a Let's Encrypt certificate that nginx reloads automatically. nginx also sends the security headers (CSP, nosniff). Caddy was used for a while and replaced by nginx, the more widely used reverse proxy. |
| O11 | Med | There was no CI or automated deployment. | Fixed: a GitHub Actions pipeline (lint, tests, build, no-TURN check, then ECR images pushed with GitHub OIDC credentials, an SSM deploy to EC2 without SSH, and a smoke test) plus Dependabot. |
| O8 | Low | `request_pair` has no rate limit. | Fixed: see SEC3. |
| O9 | Low | The favicon returned 404. | Fixed. |
| O10 | Low | `index.html` was cached together with the hashed assets. | Fixed: `index.html` is served `no-cache` and assets are immutable. |

## 6. Frontend accessibility and platform (Modern Web Guidance)

| # | Item | Status |
|---|------|--------|
| A1 | The modals were `div` overlays. | Fixed: native `<dialog>` with `showModal()`, `aria-labelledby` and an `h1` title. Esc declines and Decline is focused first. |
| A2 | The alias input had no label. | Fixed: visible label, `required`, `autocomplete="off"`, `aria-invalid` and `aria-describedby` pointing at the error. |
| A3 | The progress bar was a `div`. | Fixed: native `<progress>` with custom styling, labeled by the file name. |
| A4 | Icon-only buttons had no names. | Fixed: `aria-label` includes the file name and targets are at least 28 px. |
| A5 | Copy feedback was not announced. | Fixed: a `role="status"` bubble sits outside the button. |
| A6 | Status changes were not announced. | Fixed: errors use `role="alert"` and finished transfers are announced through one polite region. |
| A7 | There was no visible focus. | Fixed: a global `:focus-visible` outline. |
| A8 | Motion ignored reduced-motion preferences. | Fixed: `motion-safe:` classes plus a global reduced-motion rule. |
| A9 | `lang` and `title` were static. | Fixed: `lang` follows the language and the title was corrected. |
| A10 | The `animate-in` classes did nothing. | Fixed: removed. |
| A11 | The dropzone relied on click bubbling and used index keys. | Fixed. |
| A12 | Heading levels jumped. | Fixed. |
| R1–R4 | Project React and Tailwind rules: ternaries, named imports, no `React.FC`, `cn()`. | Fixed. `cn()` uses `clsx` only, leaving out `tailwind-merge` to save bundle size. |

## 7. Frontend copy (unslop-ui)

The plan from the first audit was applied:
- Removed the three feature cards, the subtitle, the footer, the tinted icon boxes, the arrow on the submit button, the emojis and the technical labels ("FileSystem API", "0 RAM", candidate types).
- Switched all copy to sentence case and moved every hard-coded string ("P2P Directo", "de", "ETA") into i18n.
- Replaced false claims ("No size limits", "resumable", "0 RAM", "folder") with accurate storage notes.

Kept on purpose: status dots and icons that are bound to real state, and spinners that show real pending work.

## 8. Security audit: DoS, rate limiting and timeouts (2026-12-29)

Code review of the backend, nginx, compose files, CI and IAM, plus a read-only review of the live AWS account in `eu-north-1` (items SEC17-SEC22). File bytes never reach the server, so the exposure is availability and unwanted pairing prompts.

| # | Sev | Item | Status |
|---|-----|------|--------|
| SEC1 | High | No connection limit per IP or in total. Each WebSocket creates an in-memory session and nginx has no `limit_conn`. With the default 1024 `worker_connections` per worker and two connections per proxied WebSocket, about 1,000 sockets from one machine stop nginx from accepting more. | Fixed: nginx allows 10 concurrent sockets and 30 handshakes per minute per IP, nginx holds 8192 connections per worker, and the backend caps sessions at 2000 (close 1013). |
| SEC2 | High | The `/ws` handshake does not check `Origin` (cross-site WebSocket hijacking). Any website can open sockets from its visitors' browsers, which turns them into a distributed source for SEC1 and lets it hold aliases. | Fixed: nginx refuses a `/ws` handshake whose `Origin` is not `https://$host` with 403. |
| SEC3 | High | No per-connection message rate limit for `request_pair`, `signal` or invalid messages. Each invalid message gets a reply and a log line that includes the input. On a `t3.micro` with Standard credits the CPU drops to its 10% baseline under load. | Fixed: per-connection token buckets (30 messages/s with a burst of 100, 1 invalid message/s with a burst of 10) close with 1008, `request_pair` is limited to 5 per minute (`RATE_LIMITED`), and rejected messages are logged without their content. Supersedes O8. |
| SEC4 | High | Aliases are guessable: about 5.2 million combinations from `random` (not a CSPRNG). Without a rate limit the whole space can be scanned in about 1.5 h at 1,000 messages/s, and each hit opens a pairing prompt for a real person. | Fixed: aliases have six digits from `secrets` (`Adjective Noun#NNNNNN`), on top of the `request_pair` rate limit. |
| SEC5 | Med | A pending pairing request never expires (see B11). An attacker can keep a victim in `incoming_request`, or re-request after each rejection, and the victim shows as busy to everyone else. | Fixed: a pending request expires after 60 s, and both sides get `pair_rejected` with `reason: "timeout"`. |
| SEC6 | Med | The 64 KB limit runs after the whole message is received. Uvicorn accepts frames up to 16 MiB by default (`ws_max_size`) and buffers them first; a few dozen in parallel exhaust the 1 GiB instance. | Fixed: uvicorn runs with `--ws-max-size 65536`, and the server closes with 1009 on a larger message. |
| SEC7 | Med | Containers have no `mem_limit` or `pids_limit`, and the backend runs as root. A backend OOM can take down the whole host instead of restarting one container. | Fixed: memory and process limits, `cap_drop: [ALL]`, `no-new-privileges` and read-only root filesystems in both compose files, and the backend runs as user 10001. |
| SEC8 | Med | No layer 7 protection in front of the origin: DNS is "DNS only" and the Elastic IP is public. AWS Shield Standard covers layers 3 and 4 only. | Deferred (2026-12-29): the Cloudflare proxy adds too much complexity for now. Rely on the nginx and backend limits (SEC1-SEC6). Revisit if an attack happens: Cloudflare proxy with the security group restricted to Cloudflare ranges, or CloudFront with AWS WAF. |
| SEC9 | Med | No `Strict-Transport-Security` header, so a first visit over `http://` can be downgraded (SSL stripping). | Fixed: `Strict-Transport-Security: max-age=300`. Raising it to a year is in BACKLOG.md. |
| SEC10 | Med | No CloudWatch alarms (CPU, CPU credits, status checks) and no budget alert. An attack is noticed only through users, and EC2 egress is billed. | Open. |
| SEC11 | Low | Uvicorn ignores `X-Forwarded-For` from the nginx container (`forwarded_allow_ips` defaults to `127.0.0.1`), so the backend sees every client as nginx. Per-IP limits must live in nginx, or `FORWARDED_ALLOW_IPS` must be set. | Fixed by design: every per-IP limit lives in nginx. The backend does not need the client IP. |
| SEC12 | Low | `/health` returns `active_clients` without a rate limit: it leaks usage and lets an attacker measure the effect of an attack. | Fixed: `/health` returns only `{"status": "ok"}` and is limited to 1 request/s per IP (burst 5). |
| SEC13 | Low | Control messages from the peer are cast (`as ControlMessage`) without runtime validation. A malicious peer can send an offer with a huge file list or names and freeze the receiver's tab. Pairing is consensual, which limits the risk. | Fixed: control messages are checked against their shape, and offers outside the limits (1-10000 files, names up to 1024 characters, consistent sizes) are rejected with `invalid_offer`. |
| SEC14 | Low | `send_json` to the partner is awaited inside the sender's loop, so a peer that stops reading blocks whoever writes to it. | Fixed: each session has a 256-message outbound queue with its own writer, and a client that fills it is disconnected with 1008. |
| SEC15 | Low | Five third-party STUN servers (Google, Cloudflare, Nextcloud, Sipgate and Twilio) see each user's public IP. Inherent to STUN; no TURN is used. | Won't fix: needed for direct P2P. Revisit if a self-hosted STUN server is added. |
| SEC16 | — | Critical CVEs in the base images and pending Dependabot pull requests. Still present in the `sha-5305cac` images: backend 2 critical and 5 high (`perl`, `util-linux`), frontend 1 critical and 5 high (`zlib`, `busybox`). | Open: already tracked in BACKLOG.md. |
| SEC17 | Med | No CloudTrail trail. Only the default 90-day event history exists: nothing is kept longer and nothing alerts on sensitive API calls. | Open. |
| SEC18 | Med | No budget or credit alert. The account is on the free plan (USD 118 of credits left, plan ends 2027-06-24). A traffic spike that burns the credits would stop the project, and nobody would be warned. | Open. Same fix as SEC10. |
| SEC19 | Low | Account-level SEC3 Block Public Access is not set and EBS snapshot public access is `unblocked`. There are no buckets or snapshots today, so nothing is exposed. | Open: both are free account-wide defaults. |
| SEC20 | Low | No VPC flow logs, so there is no network record of an attack. | Won't fix for now: cost on a single small instance. Enable during an incident. |
| SEC21 | — | GuardDuty, Inspector, Security Hub, Shield Advanced and IAM Access Analyzer are denied by the free plan's service control policy. | Not available on this plan. ECR basic scan on push covers image CVEs. |
| SEC22 | — | CloudTrail, last 30 days: every `AssumeRoleWithWebIdentity` came from this repository's `production` subject. The 24 `AccessDenied` events all date from 2026-12-24, before the OIDC subject fix (commit 812a378). There were no console logins, IAM user or key creations, or policy changes. | No action: no sign of misuse. |

Already in good shape (code and live account): the security group opens only TCP 80 and 443, there are no IAM users or access keys, the instance has termination protection and an encrypted EBS volume, the SSM agent is online, GitHub OIDC with no stored secrets, least-privilege IAM, IMDSv2 with hop limit 1, no SSH port, a strict CSP, TLS 1.2+, Docker log rotation, and `uuid4` session IDs that grant no access by themselves.
