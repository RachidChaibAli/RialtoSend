# Tasks

## 1. Backend: alias reservation

- [x] 1.1 Add `backend/src/backend/alias_registry.py` with the token table, reserved-alias index, expiry and limit of 100,000 (in `limits.py`), with an injectable clock. Verify with `backend/tests/test_alias_registry.py`: valid, unknown and expired tokens, reservation and release, expiry, and the oldest entry dropped at the limit.
- [x] 1.2 Add `aliasToken` to `WelcomeMessage` and the `resume_alias` client message to `schemas.py`, with a length limit on the token. Handle it in `main.py`: once per connection, only while `idle`, always answering with a second `welcome`. Verify with WebSocket tests for recovery, invalid token, second attempt and non-idle state, and check that no log contains the token.
- [x] 1.3 Replace an older connection that holds the alias: unregister it, notify its peer, close it with 4001. Verify with tests that `request_pair` to the alias reaches the new connection after the old socket's cleanup has run, and that a paired peer gets `peer_disconnected`.
- [x] 1.4 Draw again when a generated alias is reserved or held by an open connection, and drop the temporary alias's entry on recovery. Verify with tests for an absent owner, a connected owner whose token has expired, and release after both end.
- [x] 1.5 Document the message, field and code 4001 in `docs/WEBSOCKET_PROTOCOL.md` and the recovery flow in `docs/ARCHITECTURE.md`. Verify the examples against `schemas.py`.

## 2. Backend: idle connections

- [x] 2.1 Add the one-hour idle limit and code 4002 to `limits.py`, and the per-session timer. Verify with tests using a short limit: an idle session is closed, activity postpones the close, a paired session stays open, and a session unpaired by its peer gets a full period.
- [x] 2.2 Set the ping interval and timeout to 20 s explicitly in `main.py` and `backend/Dockerfile`. Verify that a client that stops answering is dropped within about 40 s under `docker compose`.
- [x] 2.3 Document code 4002 and the keepalive in `docs/WEBSOCKET_PROTOCOL.md`, and update the backend section of `CLAUDE.md`. Verify the values against `limits.py`.

- [x] 2.4 Check again that a session is idle just before the 4002 close. Verify with a test in which a message is handled after the timer fires.
- [x] 2.5 Start the one-hour alias expiry when the client disconnects, with a maximum of 12 hours from the assignment, and update the docs. Verify with `test_alias_registry.py` and `test_alias_recovery.py`, including recovery after an idle close.

## 3. Frontend

- [x] 3.1 Add `frontend/src/services/aliasSession.ts`: token in `sessionStorage`, Web Lock per alias with a 500 ms wait, and fallbacks that log a warning. Verify with `frontend/tests/alias.session.spec.ts`, including a lock held by another tab and storage that throws.
- [x] 3.2 Update `signaling.types.ts` and `signaling.service.ts`: send `resume_alias` first, ignore the provisional `welcome`, and redact tokens in logs. Verify with a new `frontend/tests/signaling.service.spec.ts`.
- [x] 3.3 Reconnect at once when the tab becomes visible, and handle 4002 (reconnect if visible, otherwise wait). Remove the listener on cleanup. Verify with fake timers: hidden, visible, already open, and connecting.
- [x] 3.4 Handle 4001 in `useConnectionStore.ts`: discard the token and show a new error text in Spanish and English that survives the reconnection. Verify in `connection.store.spec.ts`.
- [x] 3.5 Update the frontend section of `CLAUDE.md`, and remove the alias item from `docs/BACKLOG.md` while keeping the one about losing the pair. Verify by reading both against the code.

## 4. Integration

- [x] 4.1 Run pytest, ruff, the no-TURN grep, `npx tsc -b`, `npm run lint`, `npx vitest run` and `docker compose build`. Verify that all pass and the bundle stays under 250 kB gzip-compressed.
- [x] 4.2 In a desktop browser against `docker compose`, reload a tab and duplicate a connected one. Verify that the reload keeps the alias and the copy gets another.
- [ ] 4.3 On Android and iOS, share the link to another app and return after 10 s, 2 min and 10 min. Verify that the alias is the same, and record how long the reconnection takes.
