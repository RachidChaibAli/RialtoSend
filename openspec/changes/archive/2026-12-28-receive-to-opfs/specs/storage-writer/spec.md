# Spec Delta

## ADDED Requirements

### Requirement: Private storage for received files
When the browser provides the Origin Private File System (OPFS), the receiver SHALL write every file of an offer to OPFS as its chunks arrive, without holding the file in memory. A file SHALL count as stored only after its data has been flushed to OPFS.

#### Scenario: Batch received with OPFS
- **WHEN** an offer with three files is accepted in a browser with OPFS
- **THEN** each of the three files is written to its own OPFS file

#### Scenario: Large file received with OPFS
- **WHEN** a 10 GB file is received in a browser with OPFS
- **THEN** the received bytes are written to OPFS and are not accumulated in memory

### Requirement: Export to a chosen destination
In a secure context with `showSaveFilePicker`, the destination SHALL be chosen while accepting the offer: a save dialog for a single file, or a folder picker for two or more files. Each stored file SHALL then be copied from OPFS to its destination and deleted from OPFS once the copy succeeds.

#### Scenario: Single file
- **WHEN** an offer with one file is accepted
- **THEN** a save dialog suggesting the file's name opens, and the stored file is copied to the chosen file

#### Scenario: Batch into a folder
- **WHEN** an offer with two or more files is accepted with the default folder option
- **THEN** a folder picker opens, and each stored file is copied into that folder under its own name

#### Scenario: Name already taken in the folder
- **WHEN** the chosen folder already contains a file with the incoming file's name
- **THEN** the existing file is kept, and the incoming file is saved under a new name with a numeric suffix

#### Scenario: Unsafe file name
- **WHEN** an incoming file name contains a path separator or a character the file system rejects
- **THEN** the file is saved under a sanitized name in the chosen folder and never outside it

### Requirement: Per-file destinations
For an offer with two or more files, the receiver SHALL be able to choose each file's destination individually instead of a folder. The offer SHALL be acceptable only after every file has a destination.

#### Scenario: User picks each destination
- **WHEN** the user switches to per-file destinations and picks a destination for every file
- **THEN** the offer can be accepted, and each stored file is copied to its own destination

#### Scenario: One destination still missing
- **WHEN** per-file destinations are selected and a file has no destination yet
- **THEN** the offer cannot be accepted

### Requirement: Export failure falls back to a download
If copying a stored file to its chosen destination fails, the receiver SHALL offer the file as a browser download from OPFS instead of discarding it, and SHALL show the error.

#### Scenario: Destination becomes unwritable
- **WHEN** the copy to the chosen destination fails
- **THEN** the error is shown and the file is downloaded from OPFS with its original name

### Requirement: Download fallback from private storage
Without `showSaveFilePicker`, the receiver SHALL deliver each stored file as a browser download with the original file name, read from OPFS without copying the file into memory.

#### Scenario: Browser without File System Access
- **WHEN** a file is stored in OPFS in a browser without `showSaveFilePicker`
- **THEN** a download with the original file name is triggered

### Requirement: Private storage cleanup
The receiver SHALL remove its OPFS data when it is no longer needed: a partial file at once when its transfer is cancelled or fails, a file delivered as a download after `max(10 minutes, size / 20 MB/s)`, and, at app start, any received data older than 24 hours that no transfer in progress is using.

#### Scenario: Transfer cancelled
- **WHEN** a transfer is cancelled while a file is being received
- **THEN** that file's partial data is deleted from OPFS

#### Scenario: Download delivered
- **WHEN** a 40 GB file is delivered as a download
- **THEN** its OPFS copy is deleted about 34 minutes later (40 GB at 20 MB/s), and a 100 MB file's copy after 10 minutes

#### Scenario: Leftovers from a closed tab
- **WHEN** the app starts and OPFS holds received data last modified more than 24 hours ago
- **THEN** that data is deleted

#### Scenario: Data in use by another tab
- **WHEN** the startup cleanup finds a file that another tab is still writing
- **THEN** that file is kept and the cleanup continues with the rest

### Requirement: Disk space is shown, not checked
The receiver SHALL NOT block an offer based on the storage quota the browser reports, because browsers report an artificial figure (Brave reports a fixed 2 GiB and accepts more; Chromium reports usage plus 10 GiB). The prompt SHALL show the free disk space the transfer needs: twice the total size with OPFS, because each file is on disk twice until it is copied or downloaded, and the total size in memory mode.

#### Scenario: Offer larger than the reported quota
- **WHEN** an offer's total size exceeds the quota the browser reports
- **THEN** the offer can still be accepted

### Requirement: Disk full during a transfer
When a write to OPFS fails because storage is full (`QuotaExceededError`), the receiver SHALL fail the file with a "disk full" message, delete its partial data, end the batch and tell the sender with `transfer_cancel` carrying `code: 'disk_full'`. The sender SHALL show that the other device ran out of space.

#### Scenario: Disk fills up mid-file
- **WHEN** a write fails with `QuotaExceededError`
- **THEN** the receiver shows the disk full message, its partial data is deleted, and the sender shows that the other device ran out of space

### Requirement: Persistent storage request
On accepting an offer stored in OPFS, the receiver SHALL ask the browser to keep the site's storage persistent. A refusal SHALL NOT block the transfer.

#### Scenario: Browser refuses persistence
- **WHEN** the browser refuses persistent storage
- **THEN** the transfer continues and the refusal is logged

## MODIFIED Requirements

### Requirement: Memory fallback
When OPFS is not available, for example in a private mode that disables it, the receiver SHALL buffer every file of the offer in memory and trigger a browser download on completion.

#### Scenario: Browser without File System Access
- **WHEN** a file completes in a browser where OPFS is unavailable
- **THEN** a download with the original file name is triggered

#### Scenario: OPFS available but full
- **WHEN** OPFS is available but the offer does not fit in the free storage
- **THEN** the receiver does not fall back to memory

### Requirement: Picker cancellation rejects the offer
If the user cancels the save dialog or the folder picker opened by accepting, the receiver SHALL reject the offer and SHALL NOT fall back to memory. Cancelling a per-file destination dialog SHALL only leave that file without a destination.

#### Scenario: Dialog cancelled
- **WHEN** the save dialog or folder picker opened by accepting throws `AbortError`
- **THEN** `file_reject` is sent and the prompt closes

#### Scenario: Per-file dialog cancelled
- **WHEN** the user cancels the dialog for one file's destination
- **THEN** the prompt stays open and that file still has no destination

### Requirement: Destination errors keep the prompt open
If the save dialog, the folder picker or opening the private storage fails for any reason other than cancellation, the receiver SHALL keep the offer pending and show an error, so the user can retry or decline.

#### Scenario: Picker throws SecurityError
- **WHEN** `showSaveFilePicker` or `showDirectoryPicker` rejects with an error other than `AbortError`
- **THEN** the prompt stays open with an error message and no `file_reject` is sent

## REMOVED Requirements

### Requirement: Direct disk streaming
**Reason**: Writing straight to the chosen file keeps the data in a temporary swap file until it closes, so an interruption loses it and it cannot be resumed. It also covered only the first file of a batch, and it fails in production.
**Migration**: Files are stored in OPFS and copied to the chosen destination when they are complete (see "Private storage for received files" and "Export to a chosen destination").
