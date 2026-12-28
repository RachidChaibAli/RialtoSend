# Spec Delta

## MODIFIED Requirements

### Requirement: Prompts for incoming actions
Incoming pairing requests and file offers SHALL require an explicit accept or decline.

#### Scenario: File offer
- **WHEN** an offer arrives
- **THEN** a prompt shows the sender's alias, file names, total size and whether files are stored on disk or in memory, and, where the destination can be chosen, whether it will be asked for as a file, a folder or one destination per file

#### Scenario: Large file buffered in memory
- **WHEN** an offer contains a file larger than 1 GiB and OPFS is unavailable, so it will be buffered in memory
- **THEN** the prompt warns, naming each such file and its size, that the tab may run out of memory, and still allows accepting

#### Scenario: Large file streamed to disk
- **WHEN** an offer contains files larger than 1 GiB and OPFS is available
- **THEN** no memory warning is shown

#### Scenario: Disk space needed
- **WHEN** an offer arrives
- **THEN** the prompt shows the free disk space needed next to the total size, in plain words, and does not block accepting

#### Scenario: Choosing per-file destinations
- **WHEN** an offer with two or more files arrives and the destination can be chosen
- **THEN** the prompt offers a folder by default and an option to choose each file's destination, and with that option each file shows its chosen destination or a button to choose it

#### Scenario: Requester cancels
- **WHEN** the requester cancels or disconnects while the pairing prompt is open
- **THEN** the prompt closes and the user sees that the request was cancelled

## ADDED Requirements

### Requirement: Saving state on the receiver
While a received file is being copied from private storage to its destination, the receiver's transfer list SHALL show it as saving, distinct from transferring and completed. It SHALL show as completed once the copy succeeds or the download is triggered, and show the error if the export fails.

#### Scenario: Copy in progress
- **WHEN** every byte of a file has arrived and the copy to the chosen destination is running
- **THEN** the receiver's list shows the file as saving

#### Scenario: Copy fails
- **WHEN** the copy to the destination fails and the file is offered as a download instead
- **THEN** the receiver's list shows the export error for that file

### Requirement: Queued state after accepting
Once an offer is accepted, files that wait for earlier files of the same batch SHALL show as queued on both sides, not as waiting for approval.

#### Scenario: Batch in progress
- **WHEN** the first file of an accepted batch is transferring
- **THEN** the later files show as queued ("En cola") and can still be cancelled
