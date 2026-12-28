# Design

## Context

See proposal.md for the motivation. Current state of the receiver:

- `useTransferStore.ts` keeps one `activeWriter` per offer. The first file gets a `DirectDiskWriter` when the modal passed a `FileSystemFileHandle`. Every later file gets a `MemoryWriter`.
- Binary chunks are raw file bytes. The receiver infers which file a chunk belongs to from the order the chunks arrive in.
- `file_ack` is sent after `writer.complete()`. For `MemoryWriter`, that call also builds the `Blob` and triggers the download.
- The picker is opened in `IncomingTransferModal.handleAccept` before any other `await`, to keep the user activation from the click.
- Tests run in jsdom, which has neither OPFS nor workers.

## Goals / Non-Goals

**Goals:**
- No memory growth proportional to the file size when OPFS exists.
- An OPFS layout and a chunk format that resume and concurrent sending can reuse unchanged.
- Keep every file-transfer guarantee that exists today: byte-verified completion, a failure ends the batch, cancellation.

**Non-Goals:**
- Resume, concurrent sending, receiver-to-sender flow control, and integrity hashes.
- Making `MemoryWriter` lighter. It stays as it is, and is used only without OPFS.

## Decisions

### D1. OPFS writes go through a dedicated worker with synchronous access handles
`opfs.worker.ts` owns every `FileSystemSyncAccessHandle`. The main thread talks to it through a small typed client (`opfsClient.ts`) with these requests: `open`, `write`, `flush`, `close`, `delete`, `sweep`.

- `write(key, offset, buffer)` transfers the `ArrayBuffer` (zero copy) and calls `handle.write(buffer, { at: offset })`. Writing at an explicit offset is what makes resume and concurrent writes trivial later.
- `close` calls `flush()` and then `close()`. A file is "stored" only after this step (storage-writer spec).

Alternative: `createWritable()` on the main thread. It works in Chromium and Firefox, but support in Safari is late, it writes through a swap file like the current disk writer does, and every write is async, which is slower. Synchronous access handles have the widest support (Chrome 102, Firefox 111, Safari 15.2) and are the fastest option. Their only cost is that they need a worker. Vite bundles a worker from `new Worker(new URL('./opfs.worker.ts', import.meta.url), { type: 'module' })` as a same-origin file, which `default-src 'self'` already allows.

### D2. OPFS layout: `incoming/<offerId>/<fileIndex>`
Each file is stored under its index, not its name, so a malicious name can never escape the directory, and the key lines up with the chunk header. The original name is used only at export time. Cleanup uses `getFile().lastModified` and needs no separate manifest. A later resume change can add one manifest file in the same directory.

### D3. `OpfsWriter` implements `IStorageWriter` with an offset
The interface becomes `writeChunk(offset, chunk)`, `complete()` and `abort()`. `MemoryWriter` ignores the offset, because the receiver has already checked that it is sequential.

- `complete()` resolves when the worker has flushed and closed the file, and returns nothing to export. The store's export step does the rest (D5).
- `abort()` closes the handle and deletes the file.
- The 8 MB queue backpressure of `DirectDiskWriter` is kept: at most 8 MB of writes posted to the worker and not yet confirmed. The existing tests describe this behavior.

### D4. Writer selection per file
- When the offer arrives, the store runs `detectStorage()` (cached): it calls `navigator.storage.getDirectory()` and does a test `open` and `close` in the worker. Browsers without OPFS, or that throw in a private mode, report `memory`.
- No space check before accepting: `navigator.storage.estimate()` is not reliable. Brave reports a fixed 2 GiB quota and still accepted a 2.5 GB OPFS file in a manual test on 2026-12-28; Chromium reports usage plus 10 GiB. The prompt shows the disk space needed instead (twice the total with OPFS, the total in memory mode).
- A write that fails with `QuotaExceededError` fails the file with the `diskFull` message and sends `transfer_cancel` with `code: 'disk_full'`, which the sender shows as `peerDiskFull`.
- On accept, every file of the batch gets an `OpfsWriter` (OPFS) or a `MemoryWriter` (memory), created when that file starts. The rule "only the first file goes to disk" disappears.
- `navigator.storage.persist()` is called in the accept handler, after the picker. Its result is only logged.

### D5. Export runs after the acknowledgment, in a sequential queue
When `complete()` resolves, the store sends `file_ack ok` (file-transfer spec), sets the file to `saving` and pushes `{ key, name, type, destination }` into an export queue that handles one item at a time. The next file of the batch is received while the queue runs.

- **Chosen file handle:** `(await opfsFile.getFile()).stream().pipeTo(await dest.createWritable())`, then delete the OPFS file and mark the file `completed`.
- **Folder handle:** `dir.getFileHandle(uniqueName, { create: true })`, where `uniqueName` is a sanitized name (path separators, control characters and reserved characters replaced, length capped) with ` (n)` added before the extension while `getFileHandle(name)` without `create` succeeds. Then the same copy as for a file handle.
- **No handle:** `URL.createObjectURL(await opfsFile.getFile())` and `<a download>`. The file is marked `completed`, and the OPFS file and the URL are dropped after `max(10 min, size / 20 MB/s)`.
- **Export error:** log it, store the error key on the transfer, then use the no-handle path. The file stays received, so nothing is sent to the sender.

Alternative: acknowledge after the export. Rejected because a multi-GB copy exceeds the 20 s acknowledgment timeout, and the sender has no reason to wait for a local copy.

### D6. Destination choice in the modal
- **Single file:** `showSaveFilePicker({ suggestedName })` as today.
- **Two or more files:** the default is `showDirectoryPicker({ mode: 'readwrite' })`, called first in the accept handler. Asking for `readwrite` in the gesture avoids a second permission prompt when the copy starts.
- **Per-file option:** a toggle shows a "Choose" button for each file. Each button opens its own `showSaveFilePicker` in its own click, because a picker needs a fresh user activation and several pickers cannot be chained in a single click. Accept stays disabled until every file has a handle.
- **Cancelling:**
  - The accept-time picker throws `AbortError` and the offer is rejected, as today.
  - Cancelling a per-file picker leaves that file unchosen.
- **Disk space:** the modal shows the free space needed next to the total size; it never disables Accept.

Without `showSaveFilePicker`, the modal shows no destination controls.

### D7. Chunk header
The header is 12 bytes, big-endian: `u32 fileIndex` and `u64 offset` (`DataView.setBigUint64`).

- The sender reads `chunkSize - 12` bytes from the file for each chunk, so the message still fits the agreed size and `maxMessageSize`.
- The receiver parses the header with a pure helper (`chunkHeader.ts`). It checks that `fileIndex === offer.index` and that `offset === receivedBytesCurrentFile`. Any mismatch, or a message shorter than 12 bytes, takes the existing write-error path: fail the file, `transfer_cancel`, end the batch.
- The payload is passed to the writer as a view of the same buffer (`slice(12)`). That makes one copy of at most 64 KiB, which is acceptable. A zero-copy `Uint8Array` view is also possible because `SyncAccessHandle.write` accepts views.

Alternative: one data channel per file, so no header is needed. Rejected because it cannot carry offsets for resume and it complicates backpressure.

### D8. Protocol version
`TRANSFER_PROTOCOL_VERSION = 2` (the format before this change counts as 1).

- `file_offer.offer.protocolVersion` and `file_accept.protocolVersion` carry it.
- `file_reject` and `transfer_cancel` get an optional `code: 'protocol_version'`. The other side maps that code to the `errors.protocolVersionMismatch` translation key instead of displaying the free-text reason.
- This covers both directions. An old sender gets rejected by a new receiver. A new sender never sends bytes to an old receiver, which would otherwise write the headers into the file.

### D9. Cleanup
- `sweep(maxAgeMs)` in the worker walks `incoming/`, deletes files older than 24 h and then removes empty directories. It skips files whose handle is locked by another tab (`NoModificationAllowedError`).
- It runs once at app start, without blocking.
- The delayed deletions of D5 are `setTimeout`s. If the page is closed before they fire, the 24 h sweep collects the data later.
- On cancel or failure, `abort()` deletes the partial file at once. Files of the offer already in the export queue are complete and acknowledged, so their export continues: deleting them would lose a file the sender already counts as delivered.

## Risks / Trade-offs

- [The export copy needs about twice the file size on disk for a while, and takes time] → The prompt asks for twice the total size for this reason. A copy failure falls back to a download, so the file is not lost.
- [Browsers do not report real free space, so a transfer can fail once the disk fills] → The receiver shows a plain disk full message and the sender learns why through `code: 'disk_full'`.
- [Deleting the OPFS file while the browser is still reading the object URL for a download] → The size-based delay of at least 10 minutes. This is the user's decision, accepted as a trade-off.
- [On iOS Safari the download opens a preview or the share sheet] → Accepted. It still works.
- [Peers with mismatched builds] → The version handshake (D8).
- [OPFS data is evicted under storage pressure] → `persist()`. Only partial transfers are at risk, and they cannot be resumed yet anyway.
- [jsdom has no OPFS or workers] → Test against the `opfsClient` interface with an in-memory fake. Keep the header, name sanitizing, the delay formula and the sweep selection as pure functions with unit tests. Do a manual check in Chromium, Firefox and Safari through `docker compose up`.

## Migration Plan

This is frontend only. Deploying replaces both peers' code at their next page load. Tabs opened before the deploy are protected by the version handshake. Rollback is redeploying the previous image. Data left in OPFS by a rolled-back build is collected by the 24 h sweep once the build is deployed again.
