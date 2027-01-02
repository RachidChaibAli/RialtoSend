# Tasks

## 1. Connection

- [x] 1.1 In `webrtc.service.ts`, detach the handlers of a connection when it is closed, report when both channels are open, and report channels that close unexpectedly. Verify in `webrtc.service.spec.ts` that late events and chunks of a closed connection reach no listener.
- [x] 1.2 Add the attempt number to signal payloads, ignore answers and candidates of other attempts, and make every offer after the first start a new connection. Verify with tests for a late answer, a late candidate, and an offer received while the old connection still looks connected.
- [x] 1.3 In `useConnectionStore.ts`, replace leaving the pair with a recovery when an established connection is lost: 6 s grace period, attempts every 10 s by the initiator, a new attempt on `pair_resumed`, and a 60 s limit. Verify in `connection.store.spec.ts` with fake timers for both roles: recovery, several attempts, socket down and back, limit reached, the peer or the user leaving, an invalid description, and a first connection that fails as today.
- [x] 1.4 Add to `signaling.service.ts` a way to replace a socket that looks open, and use it once per recovery after 10 s without signals. Verify that the new socket sends `resume_pair`, that the old socket's events are ignored, and that a second silence does not replace it again.
- [x] 1.5 Document the attempt number in `docs/WEBSOCKET_PROTOCOL.md` and the recovery in `docs/ARCHITECTURE.md` and `CLAUDE.md`. Verify the times against the constants.

## 2. Transfer

- [x] 2.1 Add `transfer_resume` and `transfer_resume_ok` to `transfer.types.ts` and validate them in `controlMessage.ts`. Verify in `control.message.spec.ts`, including negative and non-integer positions.
- [x] 2.2 Sender: end the send loop as interrupted when the connection is lost, and start it again from a file index and offset. Verify in `transfer.store.spec.ts` that nothing is marked failed, that no timer fires during the pause, and that chunks continue at the exact offset with a new chunk size.
- [x] 2.3 Receiver: keep the writer open, clear the timers, and answer with its position once no file is being finalized. Verify that bytes received across two drops give the original content, with both OPFS and memory storage.
- [x] 2.4 Settle offers when the connection opens, as in the design's table. Verify with tests for a lost `file_ack` (middle and last file), a lost `file_complete`, a lost `file_accept`, a prompt left open, and accepting, declining and cancelling on each side during the drop.
- [x] 2.5 Fail a resumed offer that gets no answer in 10 s or an invalid position. Verify on both sides, and that a slow store does not trigger it.
- [x] 2.6 Handle a source file that cannot be read: fail it, send `transfer_cancel` and show a new error text in Spanish and English. Verify with a file whose read rejects.
- [x] 2.7 Update the transfer section of `CLAUDE.md`. In `docs/BACKLOG.md`, remove the item about losing the direct connection and keep the one about resuming after a reload, with what it still needs. Verify both against the code.

## 3. Interface

- [x] 3.1 Add the reconnecting flag to the connection store, and show "Reconectando…" / "Reconnecting…" in amber in the header and the pair card after 1 s, with the explanation and a live region. Verify with store tests, and by checking both languages in a browser at 360 px wide.
- [x] 3.2 Show interrupted transfers as paused, without speed or time left, and measure speed from the moment they resume. Verify with tests for the speed after a pause, and in a browser that a paused file can be cancelled.

## 4. Integration

- [x] 4.1 Run pytest, ruff, the no-TURN grep, `npx tsc -b`, `npm run lint`, `npx vitest run` and `docker compose build`. Verify that all pass and the bundle stays under 250 kB gzip-compressed.
- [x] 4.2 With each browser in its own container, disconnect one container from its Docker network during a transfer for 5, 20 and 40 s, on the sender and on the receiver. Verify that both show "Reconnecting…", the transfer continues and the SHA-256 matches.
- [x] 4.3 In the same setup, reconnect the container to another network so that its IP address changes, and in another run do not reconnect it. Verify that the first continues with a matching SHA-256 and the second ends on both sides with an error within about 100 s.
- [ ] 4.4 On Android and iOS, during a transfer: turn Wi-Fi off for 10, 30 and 50 s with mobile data disabled, move from Wi-Fi to mobile data, and lock the screen for 10 and 60 s. Record the results for each system and direction, and open the received file.
