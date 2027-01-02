# Spec Delta

## ADDED Requirements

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

## MODIFIED Requirements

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
