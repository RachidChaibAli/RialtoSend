# Proposal

## Why

A pair now survives losing the signaling server, but a transfer still ends when the direct connection does not recover within 6 seconds. On a phone, turning Wi-Fi off for more than about 10 seconds cancels it, and so does moving to mobile data. The user gets no clear sign that the app is trying to recover.

## What Changes

- When an established direct connection is lost, the clients keep the pair and build a new connection, for up to 60 seconds, instead of leaving.
- Transfers pause while the connection is down. They continue from the receiver's position in the current file, in the same batch, without a new approval.
- Confirmations, acceptances and cancellations lost in the drop are settled when the connection returns.
- Both devices show an amber "Reconnecting…" state, and active transfers show as paused instead of failed.
- If the sender cannot read a source file, the transfer fails on both sides. Today the sender stays in "transferring" and the receiver is not told.

A first connection that never succeeds still fails as it does now. Resuming after a reload or in a later pair is not included, but the messages identify the transfer by its offer, so that feature can reuse them.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `webrtc-channel`: a lost connection is rebuilt instead of ending the pair.
- `file-transfer`: transfers pause and resume from the receiver's position, and an unreadable source file is reported.
- `ui-shell`: reconnecting and paused states.

## Impact

- Frontend: `webrtc.service.ts`, `signaling.service.ts`, `controlMessage.ts`, `useConnectionStore.ts`, `useTransferStore.ts`, `transfer.types.ts`, `signaling.types.ts`, `App.tsx`, `ConnectForm.tsx`, `TransferProgressList.tsx`, `translations.ts`.
- Data channel protocol: new `transfer_resume`, `transfer_resume_wait` and `transfer_resume_ok` messages. Chunks and existing messages do not change.
- Signaling: an attempt number inside the payload that the server already relays without reading. No backend change.
- Docs: `docs/WEBSOCKET_PROTOCOL.md`, `docs/ARCHITECTURE.md`, `docs/BACKLOG.md`, `CLAUDE.md`.
