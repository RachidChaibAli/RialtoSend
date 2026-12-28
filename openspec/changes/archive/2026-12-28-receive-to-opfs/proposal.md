# Proposal

## Why

Received files only reach disk in Chromium desktop, and only for the first file of a batch. Every other file is held in RAM. That caps transfers at about 1.5-2 GB and can crash the tab. The disk path (`DirectDiskWriter`) also fails in production.

Neither path can support resuming interrupted transfers, which is a stated future goal. `createWritable()` keeps the data in a `.crswap` file until `close()`, so an interruption loses it. Reopening the file with `keepExistingData` copies the whole file each time.

The Origin Private File System (OPFS) is available in current Chromium, Firefox and Safari. It writes to disk without a temporary swap file, and the data survives reloads.

## What Changes

- **Every received file is stored in OPFS when the browser supports it.** This covers every browser with OPFS and every file of a batch. The sender's bytes no longer accumulate in RAM.
- **The file is exported to the user after it is stored.**
  - Where `showSaveFilePicker` exists, the user picks the destination when accepting the offer. A single file uses a save dialog. Two or more files use a folder picker by default, with an option to pick each file's destination one by one. Each finished file is streamed from OPFS to its destination and then deleted from OPFS.
  - Where that API is missing, the finished OPFS file is downloaded through a disk-backed object URL, without copying it into memory.
- **OPFS is cleaned up.**
  - Partial files are deleted when a transfer is cancelled or fails.
  - Files downloaded through an object URL are deleted after `max(10 min, size / 20 MB/s)`.
  - Leftovers older than 24 hours are deleted when the app starts.
- **Disk space is shown, not checked.** Browsers report artificial quotas (Brave a fixed 2 GiB), so the prompt shows the free disk space needed and never blocks. A full disk during the transfer shows a plain message on both sides. If OPFS is unavailable (for example in some private modes), the receiver buffers in memory as today, including the existing warning for files above 1 GiB.
- **The receiver asks the browser for persistent storage**, so that partial data is not evicted.
- **BREAKING (data channel protocol):** each binary chunk now starts with a header that carries the file index and the byte offset. The receiver checks both and ends the batch on a mismatch. `file_offer` carries a protocol version, and a receiver rejects an offer whose version differs from its own, so a peer running an old build is rejected with a clear error instead of corrupting data. Sending stays sequential.
- **The receiver acknowledges a file once it is durably stored in OPFS**, not after the export. The copy to the destination can take minutes, longer than the sender's 20 s acknowledgment timeout. The receiver shows a "saving" state while it exports.
- **`DirectDiskWriter` is removed.**

Out of scope: resuming transfers, sending several files at once, and receiver-to-sender flow control. The header and the OPFS layout are designed so that resume and concurrent sending can be added later without changing the storage model again.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `storage-writer`: OPFS storage replaces direct disk streaming. Adds export to a chosen destination or a download, OPFS cleanup, the disk space needed, a disk full error, and memory only when OPFS is unavailable. Picker cancellation now also applies to the folder picker.
- `file-transfer`: chunk header, protocol version in the offer, header validation, and acknowledgment after durable storage.
- `ui-shell`: the offer prompt shows the storage mode, the destination choice, the disk space needed, and memory warnings only in memory mode. The transfer list shows a "saving" state on the receiver.

## Impact

- `frontend/src/services/storageWriter.ts`: `DirectDiskWriter` is removed. A new OPFS writer, the export step and the cleanup are added.
- New worker module for OPFS synchronous access handles. It is a same-origin script, so the CSP needs no change. Bundle budget: small.
- `frontend/src/stores/useTransferStore.ts`: chunk header encoding and validation, per-file writers for the whole batch, acknowledgment timing, export queue, and the new `saving` status.
- `frontend/src/types/transfer.types.ts`: protocol version in the offer, and the `saving` status.
- `frontend/src/components/transfer/IncomingTransferModal.tsx`, `TransferProgressList.tsx` and `frontend/src/i18n/translations.ts`.
- Tests: `frontend/tests/storage.writer.spec.ts`, `frontend/tests/transfer.store.spec.ts`, and new tests for the header and the cleanup rules.
- Docs: `CLAUDE.md` (storage description), `docs/BACKLOG.md` (resolved items: direct-to-disk failure, memory limits, only the first file on disk).
- No backend, signaling or dependency changes.
