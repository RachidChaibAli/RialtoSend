# Spec Delta

## ADDED Requirements

### Requirement: Self-describing chunks
Every binary chunk on the data channel SHALL start with a fixed-size header that carries the index of its file within the offer and the byte offset of its payload within that file. Offsets SHALL support files larger than 4 GiB. A chunk, header included, SHALL NOT exceed the agreed chunk size.

#### Scenario: Chunk of a large file
- **WHEN** the sender sends the payload that starts at byte 5 000 000 000 of the second file
- **THEN** the chunk header carries file index 1 and offset 5 000 000 000

#### Scenario: Chunk size limit
- **WHEN** the agreed chunk size is 64 KiB
- **THEN** every chunk, header included, is at most 64 KiB

### Requirement: Chunk header validation
The receiver SHALL accept a chunk only if its header names the file being received and its offset equals the number of bytes received so far for that file. Otherwise it SHALL fail the file, send `transfer_cancel` for the offer and end the batch.

#### Scenario: Unexpected offset
- **WHEN** a chunk arrives whose offset differs from the bytes received so far
- **THEN** the receiver fails the file, sends `transfer_cancel` and stops the batch

#### Scenario: Chunk shorter than its header
- **WHEN** a binary message shorter than the chunk header arrives
- **THEN** the receiver fails the file, sends `transfer_cancel` and stops the batch

### Requirement: Protocol version in the offer
`file_offer` and `file_accept` SHALL carry the sender's and the receiver's transfer protocol version. A receiver SHALL reject an offer whose version is missing or differs from its own. A sender SHALL NOT send file bytes when `file_accept` has a missing or different version; it SHALL cancel the offer instead. Both sides SHALL show a version-mismatch error that asks to reload the page.

#### Scenario: Sender runs an older build
- **WHEN** an offer arrives without a protocol version
- **THEN** the receiver sends `file_reject` marked as a version mismatch, no prompt opens, and both sides show a version-mismatch error

#### Scenario: Receiver runs an older build
- **WHEN** `file_accept` arrives without a protocol version
- **THEN** the sender sends no chunk, sends `transfer_cancel` and shows a version-mismatch error

### Requirement: Acknowledgment does not wait for the export
The receiver SHALL reply `file_ack` with status `ok` once every byte of the file is stored in its private storage or memory buffer, before the file is exported to its destination or downloaded. An export that fails later SHALL be reported only on the receiver.

#### Scenario: Slow copy to the destination
- **WHEN** copying a stored file to its destination takes longer than the sender's 20 s acknowledgment timeout
- **THEN** the sender has already received `file_ack` with status `ok`, and the next file of the batch is transferred while the copy runs
