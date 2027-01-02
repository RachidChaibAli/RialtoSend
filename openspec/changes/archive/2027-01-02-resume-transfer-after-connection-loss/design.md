# Design

## Context

- `useConnectionStore` leaves the pair 6 s after `disconnected`, or at once on `failed`. Together with the time a browser needs to notice the loss, a drop of about 10 s ends the transfer, as seen on a phone on 2027-01-02.
- The server already holds a pair for 60 s, and `pair_resumed` tells both clients that one has returned.
- `startPair(initiator)` closes the current connection and creates a new one. The other client applies any offer to the connection it has.
- Every chunk carries its file index and offset. The receiver keeps the writer open and counts bytes as they arrive. The sender keeps the `File` objects.
- The transfer store keeps its send loop and receiver state at module level. Closing the channel makes `sendChunk` throw, which fails the batch.

## Goals / Non-Goals

**Goals:** one recovery path for every loss of an established connection, and resume messages that a later "resume after a reload" can use.

**Non-Goals:** resuming after a reload or in another pair, a manifest in OPFS, retrying a first connection, integrity checks, smoothing speed and time left, and the changing height of the transfer row (both in the backlog).

## Decisions

### A new connection, not an ICE restart

An ICE restart keeps the channels, so it would need no resume protocol while it works. It does not help once the channels or the transport are closed, so the new connection would be needed anyway, and both paths would need testing on every browser. A single path costs one or two seconds and the data that was in the buffers.

### Who starts, and when

Only the pair's initiator makes offers, so two offers never cross. Both clients notice a loss by themselves, because ICE stops getting answers on both sides.

| Event | Initiator | Other client |
|---|---|---|
| Loss confirmed | New attempt if its socket is open | Closes its connection and waits for an offer |
| `pair_resumed` during the grace period or the recovery | New attempt at once | Ends the grace period and waits for an offer |
| Attempt fails, or 10 s without connecting | New attempt | Waits for the next offer |
| 60 s since the loss | Leaves the pair | Leaves the pair |

Closing the old connection also lets the other side notice sooner if it still believed the connection was alive.

An offer always starts a new connection on the client that receives it, even if that client has not noticed the loss yet.

The 60 s limit is needed because the server cannot tell that two connected clients have no route between them. If a client is absent, whichever limit comes first ends the pair.

### Attempt number in the signal payload

The initiator numbers its attempts within the pair and adds the number to the payload of its offers and candidates. The other client uses the number of the offer it is answering. Answers and candidates with another number are dropped. Without this, a late answer could be applied to the wrong connection.

The server relays the payload without reading it, so the backend does not change. ICE user fragments in the SDP would also identify an attempt, but need parsing.

### A socket that looks open but is dead

After a change of network, a browser may take long to report a dead socket, and signals would be lost silently. If 10 s of recovery pass without any signal from the other client or `pair_resumed`, the client detaches and closes its socket, and connects again with `resume_pair`. The server already accepts that while the old socket looks open. Once per recovery is enough: the new socket is known to work.

It is closed without a code. The server reads that as a lost connection, so it does not end the pair.

### Resume protocol

```
sender   → transfer_resume    {offerId}
receiver → transfer_resume_wait {offerId}   (every 3 s while it is storing a file)
receiver → transfer_resume_ok {offerId, fileIndex, offset, agreedChunkSize}
sender   → chunks from (fileIndex, offset), or file_complete if offset == size
```

The receiver decides the position because the sender cannot know which buffered data was lost. The position comes from one function that returns the file index and offset. Here it reads them from memory: the tab is alive, so bytes that arrived but are still being written are not lost. A later change can read them from disk without touching the messages. For the same reason, messages carry `offerId` and never the pair or its token.

`fileIndex` equal to the number of files means that the offer is finished.

`transfer_resume_wait` exists because the sender fails an offer that gets no answer in 10 s, and it cannot tell a receiver that is still storing a file from one that is gone. Each one restarts the sender's 10 s.

The chunk size is agreed again because the new connection may have another maximum.

### Settling offers after a drop

For as long as the pair lasts, the receiver remembers how each offer ended. When the connection opens:

| Sender's situation | Sends | Receiver's answer |
|---|---|---|
| Offer accepted | `transfer_resume` | Position; the end if finished; `transfer_cancel` if it was stopped or is unknown |
| Acceptance not received | `file_offer` again | Nothing if the prompt is open; `file_accept` if accepted; `file_reject` if declined |
| Offer cancelled during the drop | `transfer_cancel` | Discards it |

If the sender receives `file_accept` for an offer that it is already sending, it ignores it.

A queue of unsent messages was rejected. Most of them would be out of date, and a resent offer could open the prompt again before a queued refusal arrives.

### Interrupting the send loop

The send loop belongs to one connection. On a loss it ends with the result "interrupted", which is neither success nor failure, and its timers are cancelled. On resume, a new loop starts at the given position. The receiver cancels its trailing-data timer and forgets a pending `file_complete`, which the sender sends again.

Pausing and continuing the same loop was rejected, because it has read-ahead data and timers tied to the old channel.

The existing limits of 15 and 20 s may overlap the time before the loss is confirmed (about 11 s), which is shorter than both.

Closing a connection detaches its handlers, so late chunks or state changes of an old connection reach nobody. Today a chunk at an unexpected offset ends the batch.

### State for the interface

The connection store has a flag that is true from `disconnected` until the connection recovers or the pair ends. The header, the pair card and the transfer rows read it. "Paused" is derived from that flag and the `transferring` status, not stored as another status, so that it can never get out of step.

The flag is set at `disconnected`, before the grace period ends: the user should see what happens from the first moment. An interruption of under a second could make the notice flash, so it is shown after 1 s.

### Protocol version

`TRANSFER_PROTOCOL_VERSION` stays at 2. Chunks and existing messages are the same, so an old and a new page can still transfer. If their connection drops, the resume fails and the transfer ends, as today.

## Risks / Trade-offs

- [No direct route from the new network, common on mobile data] → The transfer ends after 60 s with an error. There is no relay, by design.
- [A phone that suspends the tab for longer than the window] → The pair ends. Not covered here.
- [Sleeping tabs delay timers, so the 60 s limit may fire late] → The server's limit still applies to the pair.
- [A wrong position would corrupt a file without any notice] → The receiver still checks that each chunk starts where the last one ended, and the integration tests compare hashes.
- [The module-level state of the transfer store gets more complex] → Keep the changes to an interrupted result and a start position. Moving it to a controller stays in the backlog.
- [Repeated attempts use the signaling quota] → One attempt every 10 s is well under 30 messages per second.

## Migration Plan

Only the frontend changes. Pages opened before the deployment keep working with new ones until a connection drops. A rollback needs no data change.
