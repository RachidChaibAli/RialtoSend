# file-transfer Specification

## Purpose
Negotiate and stream files over the two data channels, and confirm that every byte arrived.

## Requirements

### Requirement: Offer and approval
The sender SHALL send `file_offer`, including its own alias as `senderName`, and SHALL NOT send file bytes until it receives `file_accept` for that `offerId`. The receiver MAY answer `file_reject`. File IDs SHALL be unique per offer.

#### Scenario: Offer accepted
- **WHEN** the receiver accepts
- **THEN** it replies `file_accept` with the agreed chunk size and the sender starts streaming

#### Scenario: Offer rejected
- **WHEN** the receiver rejects
- **THEN** the sender marks the pending uploads cancelled

### Requirement: Sequential batch
Files in one offer SHALL be transferred one at a time, in order, reading ahead one chunk while sending the current one.

#### Scenario: Two files
- **WHEN** the first file is acknowledged
- **THEN** the second file starts

### Requirement: Byte-verified completion
The sender SHALL drain its data buffer before sending `file_complete` with `totalBytes`. The receiver SHALL finalize only after receiving that many bytes and then reply `file_ack`. The receiver SHALL count a byte as received when it arrives, regardless of whether it has been written to storage yet; finalizing SHALL still wait until every received byte is stored. The sender SHALL mark the file completed only on `file_ack` with status `ok`.

#### Scenario: Control message overtakes data
- **WHEN** `file_complete` arrives before the last chunks
- **THEN** the receiver keeps the writer open until all bytes arrive

#### Scenario: Slow storage after all bytes arrived
- **WHEN** every byte has arrived but storage needs more than 15 seconds to write the queued data
- **THEN** the receiver does not report missing data, and replies `file_ack` with status `ok` once the data is stored

#### Scenario: Trailing data never arrives
- **WHEN** bytes are still missing 15 seconds after `file_complete`
- **THEN** the receiver aborts the writer and replies `file_ack` with status `error`

#### Scenario: No acknowledgment
- **WHEN** no `file_ack` arrives within 20 seconds
- **THEN** the sender marks the file failed and sends `transfer_cancel`

#### Scenario: Storage fails on completion
- **WHEN** the receiver's writer fails while finalizing a file
- **THEN** the receiver replies `file_ack` with status `error` and marks the file failed

#### Scenario: Buffer never drains
- **WHEN** the sender's data buffer does not drain within 15 seconds
- **THEN** the sender marks the file failed and sends `transfer_cancel` instead of `file_complete`

### Requirement: A failure ends the batch
When a file fails, both sides SHALL stop the offer and mark its remaining files cancelled. No file SHALL stay pending after its offer stopped. Losing the direct connection SHALL NOT count as a failure while the connection is being recovered.

#### Scenario: Write error on the receiver
- **WHEN** writing a received chunk fails
- **THEN** the receiver marks the file failed, sends `transfer_cancel` for the offer and the sender stops

#### Scenario: Write error during the drop
- **WHEN** data received before the drop cannot be written while the connection is down
- **THEN** the receiver marks the file failed, and the sender stops when the connection is recovered

#### Scenario: Send error mid-batch
- **WHEN** sending a chunk of the first file fails while the connection is working
- **THEN** that file is failed and the second file is cancelled

### Requirement: Cancellation
Either side SHALL be able to cancel an offer with `transfer_cancel` carrying its `offerId`; the receiver SHALL abort its writer. Cancelling a pending offer SHALL close the receiver's prompt.

#### Scenario: Sender cancels
- **WHEN** the sender cancels an active transfer
- **THEN** streaming stops and the receiver discards the partial file

### Requirement: Transfer history survives the end of a pair
When the pair ends for any reason, both sides SHALL stop every active transfer, discard partial received data, mark each active transfer failed and keep every finished transfer in the list until the user clears it.

#### Scenario: Peer disconnects mid-transfer
- **WHEN** the peer disconnects while a file is being received and an earlier file of the batch has completed
- **THEN** the partial file is discarded, the active and pending files show as failed and the completed file still shows as completed

#### Scenario: Sender loses the receiver
- **WHEN** the receiver's tab closes during an upload
- **THEN** the sender's upload shows as failed instead of disappearing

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

### Requirement: Control message validation
Each side SHALL check every control message from the peer against the shape of its type before acting on it. A message that is not JSON, has an unknown `type` or does not match its type's shape SHALL be logged and ignored, without changing any transfer.

#### Scenario: Malformed control message
- **WHEN** the peer sends `{"type": "file_accept"}` without an `offerId`
- **THEN** the message is logged and ignored, and no transfer starts

#### Scenario: Unknown control message
- **WHEN** the peer sends a control message with an unknown `type`
- **THEN** it is logged and ignored

### Requirement: Offer limits
An offer SHALL list 1 to 10000 files. Each file name SHALL be 1 to 1024 characters, each size a non-negative safe integer, and `totalBytes` SHALL equal the sum of the sizes. The receiver SHALL answer an offer outside these limits with `file_reject` and `code: "invalid_offer"`, without a prompt, and both sides SHALL show an invalid-offer error.

#### Scenario: Offer with too many files
- **WHEN** an offer that lists 10001 files arrives
- **THEN** the receiver sends `file_reject` with `code: "invalid_offer"`, opens no prompt, and both sides show an invalid-offer error

#### Scenario: Inconsistent total
- **WHEN** an offer's `totalBytes` differs from the sum of its file sizes
- **THEN** the receiver rejects it with `code: "invalid_offer"`

### Requirement: Sender respects the offer limits
The sender SHALL NOT send an offer outside the offer limits. When the user selects more than 10000 files, the sender SHALL send nothing and show a too-many-files error.

#### Scenario: Very large selection
- **WHEN** the user drops 10001 files
- **THEN** no offer is sent and the sender shows a too-many-files error

### Requirement: Transfers continue without signaling
A transfer SHALL continue while either client has no connection to the signaling server, as long as the pair has not ended and the direct connection works. Starting, accepting and cancelling offers SHALL also keep working in that state.

#### Scenario: Short signaling drop during a transfer
- **WHEN** the receiver loses its WebSocket during a transfer, the direct connection stays up and the receiver resumes the pair within 60 seconds
- **THEN** the transfer continues without restarting and the file completes with every byte

#### Scenario: Signaling server unreachable for both
- **WHEN** both clients lose their WebSockets and the direct connection still works
- **THEN** the transfer continues while they try to reconnect

#### Scenario: New offer while offline
- **WHEN** a paired user sends files while the WebSocket is down and the direct connection is up
- **THEN** the offer reaches the other user, who can accept it

### Requirement: Transfers pause with the connection
While the direct connection is being recovered, both sides SHALL pause their active offers and keep the data received so far. Transfer time limits SHALL NOT run during the pause. If the pair ends, the paused transfers SHALL fail as in any other end of a pair.

#### Scenario: Connection lost mid-file
- **WHEN** the connection is lost while a file is being sent
- **THEN** no file is marked failed or cancelled and the receiver keeps the partial file

#### Scenario: Loss while waiting for a confirmation
- **WHEN** the connection is lost after `file_complete` was sent and before `file_ack` arrived
- **THEN** the sender does not fail the file because of the time without an answer

#### Scenario: Recovery fails
- **WHEN** the recovery ends without a connection
- **THEN** the active and pending files show as failed, the partial file is discarded and the finished files are kept

### Requirement: Resume from the receiver's position
When a new connection opens, the sender of an accepted offer SHALL ask to resume it by its `offerId`. The receiver SHALL answer with the index of the file it expects and the number of bytes it already has of that file, and the sender SHALL continue from there without a new approval. Data of an earlier connection that arrives late SHALL be ignored.

#### Scenario: Data lost in the drop
- **WHEN** the sender had sent 120 MB of a file and the receiver got only 118 MB
- **THEN** the sender continues from the 118 MB that the receiver has, and the finished file is identical to the original

#### Scenario: Batch in progress
- **WHEN** the connection is lost during the third file of a batch
- **THEN** the first two files are not sent again and the rest of the batch continues in order

#### Scenario: Files in both directions
- **WHEN** each side was sending to the other when the connection was lost
- **THEN** both offers resume, each from its own receiver's position

#### Scenario: Several drops
- **WHEN** the connection is lost again after a transfer resumed
- **THEN** the transfer pauses and resumes again

### Requirement: Confirmations lost in the drop
The receiver's answer SHALL settle what the sender does not know. Files before the answered index SHALL count as acknowledged, including the whole offer if the receiver has finished it. If the receiver has every byte of the current file, the sender SHALL only complete it. If the receiver is storing a file when the question arrives, it SHALL answer once that file is stored.

#### Scenario: Lost acknowledgment of the last file
- **WHEN** the receiver stored the last file but its `file_ack` was lost
- **THEN** after the recovery the sender shows the file as completed and sends nothing again

#### Scenario: Lost completion message
- **WHEN** every byte arrived but `file_complete` was lost
- **THEN** the sender sends only `file_complete` and the receiver acknowledges the file

### Requirement: Offers not yet accepted
When a new connection opens, the sender SHALL send again an offer whose acceptance it has not received. The receiver SHALL NOT show an offer it already knows as a new one: it SHALL keep an open prompt, and SHALL repeat its answer if the user has already answered.

#### Scenario: Prompt open during the drop
- **WHEN** the connection is lost and recovered while the offer prompt is open
- **THEN** the same prompt stays open and can be accepted

#### Scenario: Accepted during the drop
- **WHEN** the user accepts an offer while the connection is down
- **THEN** the transfer starts once the connection is recovered

#### Scenario: Declined during the drop
- **WHEN** the user declines an offer while the connection is down
- **THEN** after the recovery the sender shows it as cancelled and no prompt opens again

### Requirement: Stopping during the drop
A user SHALL be able to cancel a transfer while the connection is down. It SHALL stop on that side at once and on the other side when the connection is recovered. A side asked to resume an offer that it no longer has SHALL answer with `transfer_cancel`.

#### Scenario: Sender cancels during the drop
- **WHEN** the sender cancels while the connection is down
- **THEN** after the recovery the receiver shows the transfer as cancelled and discards the partial file

#### Scenario: Receiver cancels during the drop
- **WHEN** the receiver cancels while the connection is down
- **THEN** after the recovery the sender shows the transfer as cancelled and sends no more data

### Requirement: Resume that gets no answer
If a resumed offer is not settled within 10 seconds of the new connection opening, or the answer names a position outside the offer, the side that notices SHALL fail the offer and send `transfer_cancel`. Time the receiver spends storing a file before answering SHALL NOT count as long as it is still working.

#### Scenario: Other side does not resume
- **WHEN** the receiver of a paused offer gets no request to resume it within 10 seconds of the new connection
- **THEN** it fails the offer and discards the partial file

#### Scenario: Invalid position
- **WHEN** the answer names an offset greater than the file's size
- **THEN** the sender fails the offer, sends `transfer_cancel` and sends no data

### Requirement: Unreadable source file
When the sender cannot read a file it is sending, it SHALL fail that file, send `transfer_cancel` for the offer and show that the file could not be read.

#### Scenario: File changed or removed
- **WHEN** the source file is modified or deleted on the sender's disk during the transfer
- **THEN** the sender shows the read error for that file, and both sides end the batch
