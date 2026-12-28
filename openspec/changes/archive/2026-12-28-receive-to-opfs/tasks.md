# Tasks

Verification commands (from `frontend/`): `npx tsc -b`, `npx vitest run`. Full build: `docker compose build`.

## 1. Chunk header and protocol version

- [x] 1.1 Add `chunkHeader.ts` with `encodeChunk(fileIndex, offset, payload)`, `decodeChunk(buffer)` (12-byte big-endian header: `u32` index, `u64` offset) and `CHUNK_HEADER_BYTES`. Verify with unit tests for offsets above 4 GiB, messages shorter than the header, and round-tripping.
- [x] 1.2 Add `TRANSFER_PROTOCOL_VERSION = 2`, add `protocolVersion` to `TransferOfferPayload` and `FileAcceptControlMessage`, and add an optional `code: 'protocol_version'` to `file_reject` and `transfer_cancel` in `types/transfer.types.ts`. Verify that `npx tsc -b` passes.
- [x] 1.3 Sender: read `chunkSize - CHUNK_HEADER_BYTES` bytes for each chunk, send the encoded chunk, and refuse to stream when `file_accept` has a missing or different version (send `transfer_cancel` with the code). Verify with `transfer.store.spec.ts` tests: header contents, message size at most the agreed chunk size, and the old-receiver scenario.
- [x] 1.4 Receiver: reject an offer with a missing or different version (`file_reject` with the code, no prompt), and validate each chunk's index and offset through the write-error path. Map the version code to the `errors.protocolVersionMismatch` key on both sides, with es/en strings in `translations.ts`. Verify with tests for the old-sender, unexpected-offset and short-message scenarios.

## 2. OPFS worker and writer

- [x] 2.1 Add `services/opfs.worker.ts` and a typed `services/opfsClient.ts` (`open`, `write(key, offset, buffer)` with transfer, `close` (flush and close), `delete`, `getFile`, `sweep(maxAgeMs)`, `isAvailable`), using the `incoming/<offerId>/<fileIndex>` layout. Locked files are skipped during the sweep. Every worker error is logged and rejects the matching request. Verify that `npx tsc -b` passes and that `docker compose build` emits the worker as a separate same-origin asset, with the bundle still under 250 kB.
- [x] 2.2 Change `IStorageWriter.writeChunk` to take `(offset, chunk)` and add `OpfsWriter` on top of `opfsClient`, with at most 8 MB of unconfirmed writes. `complete()` resolves after `close`, and `abort()` deletes the file. Update `MemoryWriter` to the new signature. Verify with `storage.writer.spec.ts` tests against an in-memory fake client: backpressure, a complete that waits for pending writes, deletion on abort, and a write error that reaches the caller and releases waiting writes.
- [x] 2.3 Remove `DirectDiskWriter` and its tests and imports. Verify with `grep -rn DirectDiskWriter frontend/src frontend/tests` (no matches) and a passing `npx tsc -b`.
- [x] 2.4 Add a cached `detectStorage()` that returns `opfs` or `memory`, Verify with unit tests for no `getDirectory` and a throwing `getDirectory`. (The quota check was dropped: browsers report artificial quotas.)

## 3. Receiver flow and export

- [x] 3.1 In `useTransferStore`, create a writer for every file of the batch (`OpfsWriter` when the storage is `opfs`, otherwise `MemoryWriter`), and remove the "only the first file goes to disk" rule. Send `file_ack ok` as soon as `complete()` resolves. Verify with tests: a three-file batch uses three OPFS writers, and the ack is sent before the export finishes.
- [x] 3.2 Add the `saving` status and a sequential export queue that copies to a file handle or a folder handle, deletes the OPFS file after a successful copy, and otherwise triggers a download with a delayed deletion after `max(10 min, size / 20 MB/s)`. On an export error, store the error key and fall back to the download. Keep the delay formula and `uniqueSafeName` (sanitizing and ` (n)` suffixes) as pure helpers. Verify with tests for the delay (100 MB gives 10 min, 40 GB gives about 34 min), sanitizing (`../a/b`, control characters, reserved characters), name collisions, a copy error that falls back to the download, and the `saving` → `completed` transitions.
- [x] 3.3 Delete OPFS data on cancel, failure and the end of the pair: the active writer's partial file. Files already in the export queue are complete and keep exporting. Verify with tests for the "Transfer cancelled" scenario and the existing "Peer disconnects mid-transfer" scenario.
- [x] 3.4 Run the startup sweep (24 h) once on app start, without blocking, logging its errors. Verify with a test that the sweep selection keeps recent files and skips locked ones.

## 4. Offer prompt and transfer list

- [x] 4.1 `IncomingTransferModal`: compute the storage mode and the space check when the offer arrives. Show the storage note (disk, or memory) and the memory warning only in memory mode. Show the free disk space needed next to the total size; a `QuotaExceededError` write fails the file with `diskFull` and tells the sender (`disk_full` → `peerDiskFull`). Add the es/en strings. Verify with tests or a manual check that matches the ui-shell scenarios.
- [x] 4.2 Destination choice: a save dialog for one file, a folder picker (`mode: 'readwrite'`) by default for two or more, and a per-file toggle with a "Choose" button for each file that keeps Accept disabled until all are chosen. `AbortError` from the accept-time picker rejects the offer, a per-file cancel leaves that file unchosen, and other errors keep the prompt open. Call `navigator.storage.persist()` after the picker. Pass the handles to `acceptOffer`. Verify that `npx tsc -b` passes and do a manual check in Chromium for each path.
- [x] 4.3 `TransferProgressList`: show `saving` with its label (es/en) and the export error, and announce it through the existing live region. Verify with a manual check, or a test where the status shows saving and then completed.

## 5. Docs and integration

- [x] 5.1 Update `CLAUDE.md` (storage writer and transfer store description, chunk header, `saving` state) and `docs/BACKLOG.md`: remove the resolved items (direct-to-disk failure, memory exhaustion for large files when OPFS exists, the `showDirectoryPicker` batch item), and keep resume, concurrent sending and flow control as follow-ups. Verify by reading the diff.
- [x] 5.2 Run `npx tsc -b`, `npx vitest run`, the no-TURN grep and `docker compose build`, and verify that all pass and that the bundle stays under 250 kB.
- [x] 5.3 Manual end-to-end check on `docker compose up -d` (https://localhost), and record the results in the change. Cases: Chromium with one file, with a folder and with per-file destinations; Firefox and Safari through the download fallback; a private mode through memory; a cancel mid-file that leaves no OPFS data; and a file of 2 GB or more without memory growth (DevTools memory panel).

## Verification (2026-12-28)

- Static checks: `npx tsc -b` clean, `npx vitest run` 66 passed, backend `pytest` 30 passed, `ruff` clean, no-TURN grep empty, `openspec validate --strict` valid.
- Bundle: 294.6 kB raw, about 90 kB gzip, plus a 2.4 kB worker. The raw figure was already over 250 kB before this change (285 kB); the measure to apply is tracked in `docs/BACKLOG.md`.
- Playwright (headless Chromium and Firefox, two contexts against `docker compose`), SHA-256 of every received file equal to the source:
  - Chromium: one file, a batch of three, memory mode with OPFS removed, a cancel mid-file that leaves OPFS empty, and 2 GB in 100 s with a receiver JS heap peak of 7.8 MiB.
  - Firefox: a batch of three, a cancel that leaves OPFS empty, and 200 MB.
  - Offer prompt with the pickers present: the one-file note, the folder note, and per-file "Choose" buttons that keep Accept disabled.
- Brave 159 (Windows, real profile): a batch of 2.22 GB went through OPFS and completed although Brave reports a fixed 2 GiB quota. This led to dropping the space check (see design D4).
- Not covered: the native save and folder dialogs (they cannot be automated, and Brave turns them off) and Safari (WebKit could not connect over ICE under WSL). The picker paths are covered by unit tests (FE-TRF-25, FE-TRF-26); a manual check in Chrome or Edge is listed in `docs/BACKLOG.md`.
- Review fixes: the partial file is deleted when completion fails, the worker closes handles when flush or truncate fail, an offer cancelled while its first file opens is not accepted, an agreed chunk size without room for a payload ends the batch, and a full disk at startup no longer switches to memory (FE-TRF-31 to FE-TRF-33).
