# Backlog

Pending work, not yet specified. Start each item with an OpenSpec change. See [AUDIT.md](AUDIT.md) for the full audit and what was fixed.

## Next (reported in production, 2026-12-24)
- **A short network drop ends the whole transfer.** A brief Wi-Fi interruption should not abort the batch. At minimum, survive a short drop (the 6 s `disconnected` grace period and ICE restart); ideally resume from the last received byte. Related: losing the signaling WebSocket ends the pair, and the alias changes on reconnection (both below).
- **Transfers are slow.** Both sides spend a long time waiting: the sender for the receiver to consume, and the receiver for the sender. Measure first (chunk size, the 512 KB / 64 KB buffered-amount thresholds, the single read-ahead, disk write latency), then tune the pipeline.

## Deployment follow-ups
- ECR scan of the first images: backend (Debian 13) has 2 critical (`perl`) and 5 high (`util-linux`); frontend (Alpine) has 1 critical (`zlib`) and 5 high (`busybox`). Update the base images and rebuild.
- Review the 11 open Dependabot pull requests. The vite 8 and vitest 5 majors fail CI; consider a monthly schedule and grouping majors.
- Each deployment needs two approvals because both `images` and `deploy` use the `production` environment.
- The instance disk is 64% used (2.5 GB free of 6.8 GB) after the first deployment; watch it.

## Features and debt
- End-to-end integrity check per file (SHA-256 or CRC32).
- Resume interrupted transfers. Received bytes now persist in OPFS and chunks carry their offset, so it needs a session that survives a drop, a `file_resume {offerId, fileId, offset}` message and a manifest of the offer in OPFS.
- Send several files of a batch at once. The chunk header already names the file, so the receiver can write them in parallel.
- Move the module-level transfer state in `useTransferStore.ts` into a session controller.
- Without OPFS (some private modes), large files can exhaust the tab (about 1.5-2 GB). Building the `Blob` on completion copies the chunks, so the peak is about twice the file size. The offer prompt warns above 1 GiB.
- Pairing requests never time out on the server (the requester can cancel from the UI).
- Receiving has no real backpressure: `OpfsWriter` pauses `writeChunk`, but the data channel keeps delivering, so a slow disk grows memory. Needs receiver-to-sender flow control (for example a periodic ack every N MB that the sender waits for).
- A transfer that fails before its export leaves the empty destination file created by the save dialog (and possibly a Chrome `.crswap` file if the tab dies during the export copy).
- Losing the signaling WebSocket ends the pair, even when the direct WebRTC transfer is still healthy.
- The server assigns a new alias on every reconnection; a peer must re-enter it after a network drop.
- Rate-limit `request_pair` per connection (aliases can be guessed to spam prompts).

## Testing
- Missing store tests: read-ahead.
- No tests for the signaling service or UI components.
- Not checked by hand yet: the native save dialog, folder picker (including a name collision) and per-file destinations in Chrome or Edge, with the "Guardando…" state during the copy. Brave turns these dialogs off.
- No real-browser test of the WebRTC lifecycle: add a Playwright test with two browser contexts (pair, transfer, download) and run it in CI against `docker compose`.

## Cleanup
- Backend tests warn that `httpx` with `starlette.testclient` is deprecated (install `httpx2`).
- The 250 kB bundle budget in `openspec/config.yaml` is exceeded if measured raw (294 kB raw, 90 kB gzip). Decide which measure applies.
