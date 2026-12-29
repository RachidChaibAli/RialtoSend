# Proposal

## Why

A review of the transfer flow control found two problems:

- The receiver's 8 MB in-flight cap in `OpfsWriter` does not throttle anything. `onmessage` starts a new `handleIncomingChunk` for every chunk without waiting for the previous one, so the cap only delays one handler while later chunks keep posting writes. It neither bounds memory nor slows the sender: a data channel cannot be paused from JavaScript, so SCTP flow control never reaches it.
- The send low-water mark of 64 KB is a single chunk. On a fast link that drains in well under a millisecond, while refilling needs several sequential `Blob` reads, so the buffer can run empty between refills.

## What Changes

- Remove the in-flight cap from `OpfsWriter`. Writes are still tracked so that `complete()` waits for all of them and a failed write is reported.
- Raise the send low-water mark from 64 KB to 256 KB. The high-water mark stays at 512 KB.

Real receiver-to-sender flow control stays in `docs/BACKLOG.md`.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `webrtc-channel`: send backpressure resumes at 256 KB instead of 64 KB.

## Impact

- `frontend/src/services/webrtc.service.ts`: `LOW_WATER_MARK`.
- `frontend/src/services/storageWriter.ts`: `OpfsWriter.writeChunk` and `OPFS_IN_FLIGHT_HIGH_WATER_MARK`.
- Tests: `frontend/tests/storage.writer.spec.ts`, `frontend/tests/transfer.store.spec.ts`.
- Docs: `CLAUDE.md`, `docs/BACKLOG.md`.
