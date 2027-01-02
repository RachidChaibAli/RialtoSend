# Tasks

## 1. Backend

- [x] 1.1 Add `pairToken` to `PairAcceptedMessage`, and the `resume_pair`, `pair_resumed` and `pair_resume_failed` messages to `schemas.py`. Issue one token per client on `accept_pair` and keep it in its session until the pair ends. Verify with tests that the two tokens differ and stop working after `leave_pair`.
- [x] 1.2 Add the 60 s hold to `limits.py` and hold the pair when a paired socket is lost without a deliberate close. Verify with tests using a short limit: no `peer_disconnected` during the hold, one when it ends, `PEER_UNAVAILABLE` for a request to either client, and a hold for 1005, 1006 and 1011, and an immediate end for 1000, 1001, 1008 and 1009.
- [x] 1.3 End the pair correctly when a client is absent: the partner leaves, both are absent, or `resume_alias` recovers the alias of a held session. Verify with tests that no session, alias lookup, token or timer is left behind.
- [x] 1.4 Handle `resume_pair` in `main.py`: move the alias, tokens and pair to the new session and send `welcome` and `pair_resumed`. Verify with tests for a return in time, an old socket still open, two drops in a row, both clients dropping, an alias older than 12 hours, an unknown token followed by `resume_alias`, a second attempt and a non-idle state. Check that signals are relayed after resuming and that no log contains a token.
- [x] 1.5 Update `test_be_disc_03` and any other test that expects an immediate `peer_disconnected`, so that each one covers a deliberate close or a hold. Verify that `backend/.venv/bin/pytest backend/tests` and `backend/.venv/bin/ruff check backend` pass.
- [x] 1.6 Document the messages, the field and the hold in `docs/WEBSOCKET_PROTOCOL.md`, and update the state diagram and "Instant Teardown" in `docs/ARCHITECTURE.md` and the backend section of `CLAUDE.md`. Verify the examples and values against `schemas.py` and `limits.py`.

## 2. Frontend

- [x] 2.1 Add the new messages to `signaling.types.ts`. In `signaling.service.ts`, keep the pair token in memory, send `resume_pair` first when there is one, fall back to `resume_alias` on failure, and redact both tokens in logs. Verify in `signaling.service.spec.ts`, including the ignored first `welcome` and an `error` reply.
- [x] 2.2 Limit the backoff to 5 s while there is a pair token, and reconnect at once on the browser's `online` event, removing the listener on cleanup. Verify with fake timers, both paired and unpaired.
- [x] 2.3 In `useConnectionStore.ts`, keep the alias, pair, WebRTC connection and transfers when the socket closes and the pair can be resumed, and forget the token whenever the pair ends. Verify in `connection.store.spec.ts`: drop while connected, drop during WebRTC setup, close codes 1008, 1009, 1013 and 4001, WebRTC lost while offline, and leaving while offline.
- [x] 2.4 Handle `pair_resumed` (update the peer) and `pair_resume_failed` (end the pair with `connectionLost`). Verify in `connection.store.spec.ts` that an active transfer survives the first and is marked failed by the second.
- [x] 2.5 Update the frontend section of `CLAUDE.md` and the "short network drop" item of `docs/BACKLOG.md`, leaving only the second change: rebuild WebRTC and resume from the receiver's offset. Verify by reading both against the code.

## 3. Integration

- [x] 3.1 Run pytest, ruff, the no-TURN grep, `npx tsc -b`, `npm run lint`, `npx vitest run` and `docker compose build`. Verify that all pass and the bundle stays under 250 kB gzip-compressed.
- [x] 3.2 Against `docker compose`, transfer a large file between two browser contexts and cut only the WebSocket of each side in turn, then of both, without restarting the backend. Verify that the transfer continues, the pair resumes and the received file has the same SHA-256 as the original.
- [x] 3.3 In the same setup, close one tab during a transfer. Verify that the other side is notified within a few seconds.
- [ ] 3.4 On Android and iOS, turn Wi-Fi off and on for 3, 10 and 30 s during a transfer. Record whether WebRTC recovers and how long the pair takes to resume, as input for the second change.
