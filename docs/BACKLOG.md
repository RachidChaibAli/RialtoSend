# Backlog

Pending work, not yet specified. Start each item with an OpenSpec change. See [AUDIT.md](AUDIT.md) for the full audit and what was fixed.

## Next (reported in production, 2026-12-24)
- **Widen the transfer over several channels.** Plan sending over several data channels at once (the chunk header already carries file index and offset, so chunks can arrive in any order and be written at their offset). Channels of one `RTCPeerConnection` share a single SCTP association and its congestion control, so they mainly help when one channel's buffer limit is the cap; several peer connections give independent associations. Measure first (RTT, the 512 KB / 256 KB buffered-amount thresholds, chunk size) to see whether one channel is the cap.

## Security hardening (audit 2026-12-29, AUDIT.md section 8)
- Raise HSTS from `max-age=300` to a year (`31536000`) after a week in production, and decide on `includeSubDomains` and `preload`. (SEC9)
- CloudWatch alarms on CPU, CPU credit balance and status checks, plus a budget alert on credit use. (SEC10, SEC18)
- A CloudTrail trail for management events, delivered to S3 with log file validation. (SEC17)
- Turn on account-level S3 Block Public Access and block public EBS snapshots. (SEC19)
- Deferred: layer 7 DDoS protection in front of the instance (Cloudflare proxy or CloudFront with AWS WAF). Too complex for now; revisit after an attack. (SEC8)

## Deployment follow-ups
- ECR scan of the first images: backend (Debian 13) has 2 critical (`perl`) and 5 high (`util-linux`); frontend (Alpine) has 1 critical (`zlib`) and 5 high (`busybox`). Update the base images and rebuild.
- Review the 11 open Dependabot pull requests. The vite 8 and vitest 5 majors fail CI; consider a monthly schedule and grouping majors.
- Each deployment needs two approvals because both `images` and `deploy` use the `production` environment.
- The instance disk is 64% used (2.5 GB free of 6.8 GB) after the first deployment; watch it.

## Features and debt
- On mobile, make saving straight to Downloads the main action of the incoming-transfer prompt, and choosing a destination folder a secondary one. Picking a destination is not the usual pattern on phones, where files just go to Downloads. Today `IncomingTransferModal.tsx` opens the save dialog or folder picker wherever the browser supports it.
- Review the translations and the language selector. A screenshot from a phone shows Spanish twice in the selector (reported 2026-12-31).
- End-to-end integrity check per file (SHA-256 or CRC32).
- Resume interrupted transfers after a reload or in a later pair. Received bytes persist in OPFS and `transfer_resume` already continues an offer from the receiver's position while both tabs stay open. It still needs a manifest of the offer in OPFS, the position read from disk (`receiverPosition` in `useTransferStore.ts` reads it from memory), a secret per offer, and the sender to select the same file again.
- Send several files of a batch at once. The chunk header already names the file, so the receiver can write them in parallel.
- Review the whole frontend on phones, at narrow widths and with a transfer running. Reported on 2027-01-02: during a transfer on a phone, the box with the megabytes, speed and time left keeps growing and shrinking vertically. Likely cause, not reproduced yet: in `TransferRow` (`TransferProgressList.tsx`) the speed and time block does not shrink, so each time its text changes width the "X MB of Y GB" text next to it wraps to a second line or back. Give the changing figures a stable layout (for example their own line on narrow screens, no wrapping and `tabular-nums`) and check that the row height stays the same during a whole transfer.
- The time remaining changes too fast to read. It is recomputed from the average speed on every UI update (every 250 ms, `UI_UPDATE_INTERVAL_MS`). Smooth the speed (for example an exponential moving average) and refresh the shown value about once a second, rounding long times ("about 2 min").
- Move the module-level transfer state in `useTransferStore.ts` into a session controller.
- Without OPFS (some private modes), large files can exhaust the tab (about 1.5-2 GB). Building the `Blob` on completion copies the chunks, so the peak is about twice the file size. The offer prompt warns above 1 GiB.
- Receiving has no backpressure: the data channel keeps delivering whatever the disk does, so a slow disk grows memory. Needs receiver-to-sender flow control (for example a periodic ack every N MB that the sender waits for).
- A transfer that fails before its export leaves the empty destination file created by the save dialog (and possibly a Chrome `.crswap` file if the tab dies during the export copy).

## Testing
- Missing store tests: read-ahead.
- No tests for UI components.
- Alias recovery is not checked on real phones yet: on Android and iOS, share the link to another app, return after 10 s, 2 min and 10 min, and check that the alias is the same and how long the reconnection takes.
- Recovery of the direct connection is not checked on real phones yet: on Android and iOS, in both directions and during a transfer, turn Wi-Fi off for 10, 30 and 50 s with mobile data disabled, move from Wi-Fi to mobile data, and lock the screen for 10 and 60 s. Record the results and open the received file.
- Not checked by hand yet: the native save dialog, folder picker (including a name collision) and per-file destinations in Chrome or Edge, with the "Guardando…" state during the copy. Brave turns these dialogs off.
- No real-browser test of the WebRTC lifecycle: add a Playwright test with two browser contexts (pair, transfer, download) and run it in CI against `docker compose`.

## Cleanup
- Backend tests warn that `httpx` with `starlette.testclient` is deprecated (install `httpx2`).
