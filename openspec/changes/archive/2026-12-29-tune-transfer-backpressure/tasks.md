# Tasks

## 1. Remove the receiver in-flight cap

- [x] 1.1 In `frontend/src/services/storageWriter.ts`, remove `OPFS_IN_FLIGHT_HIGH_WATER_MARK` and the wait in `OpfsWriter.writeChunk`. Update `frontend/tests/storage.writer.spec.ts` and the comment in `frontend/tests/transfer.store.spec.ts`. Verify with `npx tsc -b` and `npx vitest run`.

## 2. Raise the send low-water mark

- [x] 2.1 In `frontend/src/services/webrtc.service.ts`, set `LOW_WATER_MARK` to 256 KB. Update `CLAUDE.md` and `docs/BACKLOG.md`. Verify with `npx vitest run tests/webrtc.service.spec.ts`.
