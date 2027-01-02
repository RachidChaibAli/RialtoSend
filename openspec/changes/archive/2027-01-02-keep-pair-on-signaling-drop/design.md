# Design

## Context

- The client ends the pair in the `disconnected` status handler of `useConnectionStore.ts`. The server does the same for the partner in `handle_disconnect`.
- A reconnecting client sends `resume_alias` first. If its old session is still registered, the server drops it with 4001 and notifies the partner.
- WebRTC needs signaling only for setup. Once connected, the data channels do not depend on the WebSocket.
- uvicorn detects a dead socket after up to 40 s. A browser often notices its own drop sooner, so a client can return before the server knows that it left.
- All server state is in memory, in one process.

## Goals / Non-Goals

**Goals:** keep a pair through a signaling drop, and leave a base on which the second change can rebuild WebRTC.

**Non-Goals:** rebuilding WebRTC (the 6 s grace period does not change), resuming after a reload, keeping pairs across a backend restart.

## Decisions

### A separate pair token

Each client gets 256 random bits in `pair_accepted`. The server keeps it in the session, where resetting the session removes it, and looks it up among at most 2000 sessions, once per connection.

The alias token is not used because it expires 12 hours after the alias was assigned, and a transfer can last longer. It also survives a reload in `sessionStorage`, when the page has already lost its direct connection and its files. The pair token is kept only in memory, so a reloaded or duplicated tab cannot resume a pair it is no longer part of.

The token does not change when the pair resumes. If the connection drops again before `pair_resumed` arrives, the client still has a valid token.

This token identifies a returning connection, not a transfer. A later feature that resumes downloads must identify them by `offerId`.

### Hold the session, then move the pair to the new one

When a paired socket is lost, the session stays registered as `paired`, marked as closed so nothing is queued for it, with a 60 s timer. It therefore still holds its alias, is unavailable to requesters and counts towards the session cap without extra code. Its alias token is released when the socket is lost, so the one-hour away period starts then, and held again on resume.

On `resume_pair`, the new session takes the alias, alias token, pair token and partner of the old one, and the partner is pointed to the new session ID. The old session is unregistered first, as `resume_alias` already does, so its later cleanup finds nothing to remove. If its socket was still open, it is closed with 4001 in the background.

Putting the new socket into the old session was rejected: the endpoint loop, the writer task and the timers of the new connection already refer to its own session.

When a hold ends, or the partner leaves, both sessions are cleaned up: a connected one returns to `idle` with `peer_disconnected`, and an absent one is removed.

### What counts as a deliberate close

| How the socket ends | Pair |
|---|---|
| Client close with 1000 or 1001 (tab closed) | Ends at once |
| Server close for abuse limits or unread messages (1008, 1009) | Ends at once |
| Replaced through `resume_alias` (4001) | Ends at once |
| Anything else: 1005, 1006, ping timeout | Held for 60 s |

uvicorn reports 1005 both for a close without a code and for a TCP connection that ends without a close frame, which is the usual network drop. The two cannot be told apart, so 1005 holds the pair.

If a browser does not report a closed tab, the pair is held for nothing. The partner still notices through WebRTC in a few seconds.

### Messages

```
client → resume_pair {token}
server → welcome {recovered alias}     then pair_resumed {peerId, peerDisplayName}
      or pair_resume_failed            then the client sends resume_alias
partner ← pair_resumed {peerId, peerDisplayName}
```

With a pair token, the client sends `resume_pair` instead of `resume_alias` as its first message and ignores the first `welcome`, as it does today. Sending `resume_alias` first would end the held pair. `pair_resume_failed` leaves the connection `idle`, so the alias can still be recovered. An `error` reply to `resume_pair` is handled as a failure.

`pair_resumed` does not repeat who the initiator is: both clients know it from `pair_accepted`. It tells each client the partner's new session ID. The second change can use it as the moment when a new WebRTC negotiation is possible.

No message tells the partner that the other side is absent. Its transfer is not affected, so it has nothing to do or show.

### When the client keeps the pair

The signaling service keeps the pair token and the store decides. On a close, the store keeps the pair if it is paired, WebRTC has been connected at least once, and the code is not 1008, 1009 or 4001. It does not require WebRTC to be connected at that moment, because one network drop usually affects both connections. The existing 6 s grace period decides whether WebRTC recovered.

If the drop happens during WebRTC setup, the pair ends as today: signals sent meanwhile are lost, and recovering would need a new negotiation.

Whenever the store ends the pair, it also forgets the token. If that happens offline, `leave_pair` cannot be sent; the later `resume_alias` finds the held session and ends the pair on the server.

The client sets no time limit of its own. While its direct connection works, it continues and lets the server decide when it returns.

### A window of 60 seconds

It starts when the server notices the drop, so the real time is between 60 and 100 s. A longer window tolerates longer phone suspensions, but keeps a pair without a partner for longer.

With the 30 s maximum backoff, a client could miss most of the window waiting. The 5 s maximum gives at most about 12 handshakes per minute, under the nginx limit of 30 per IP.

## Risks / Trade-offs

- [Moving from Wi-Fi to mobile data still ends the transfer] → Expected: WebRTC must be rebuilt, in the second change.
- [The browser believes that a dead socket is open, and the 60 s pass before it reconnects] → The server's close should reach it once the network is back. Measure it in the manual test.
- [One client has no internet for over 60 s but the direct connection works, for example on a LAN] → The pair ends when its time runs out, if the partner is connected. Accepted.
- [A backend restart loses every pair] → As today. Transfers continue until the first client returns and fails to resume.
- [Held sessions use places of the 2000-session cap, and a client returning to a full server gets 1013] → It keeps trying. Each place is used for at most 60 s more.
- [A stolen pair token lets someone take a place in the pair] → It needs code running in the page. It does not give access to the existing direct connection.

## Migration Plan

Deploy backend and frontend together as usual. A page already open ignores `pairToken`, drops its pair and sends `resume_alias`, which ends the held pair at once, as today. A rollback needs no data change.
