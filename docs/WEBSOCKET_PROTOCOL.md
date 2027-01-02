# WebSocket Protocol Specification

## 1. Overview
All client-to-server and server-to-client messaging is serialized using JSON over a single WebSocket connection established at `/ws`.

Every message contains a mandatory `type` string attribute indicating the message purpose.

---

## 2. Server-to-Client Messages

### 2.1. `welcome`
Sent immediately after the WebSocket handshake is accepted. `displayName` has the form `Adjective Noun#NNNNNN`; the six digits come from a cryptographically secure random source.
```json
{
  "type": "welcome",
  "sessionId": "c3d4e5f6-7a8b-4c0d-9e1f-2a3b4c5d6e7f",
  "displayName": "Red Strawberry#022331",
  "aliasToken": "Zk3v0m1Qw8rT5yUeXaBcDfGhJkLnPq2s4t6v8x0z1A7"
}
```
`aliasToken` recovers `displayName` on a later connection (see `resume_alias`). It is valid while the connection is open and for one hour after it closes, but never for more than 12 hours from when the alias was assigned. It is a secret: never put it in a URL or a log.

The server does not assign an alias to anyone else while its token is valid or a connection holds it. It remembers at most 100,000 tokens and forgets the oldest beyond that.

### 2.2. `incoming_request`
Sent to Peer B when Peer A requests to connect with B.
```json
{
  "type": "incoming_request",
  "fromSessionId": "c3d4e5f6-7a8b-4c0d-9e1f-2a3b4c5d6e7f",
  "fromDisplayName": "Red Strawberry#022331"
}
```

### 2.3. `pair_accepted`
Sent to both peers when the target peer accepts the pairing request.
```json
{
  "type": "pair_accepted",
  "peerId": "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d",
  "peerDisplayName": "Blue Mango#774105",
  "initiator": true,
  "pairToken": "q7Lr2NcV9sXbTz4KjMh6WfYp1DgRe8UaHo3iBvCx5Zk"
}
```
*Note:* The peer with `"initiator": true` is responsible for creating the WebRTC SDP offer.

`pairToken` returns this client to the pair after a lost connection (see `resume_pair`). Each client gets a different one, valid until the pair ends. It is a secret: keep it only in memory and never put it in a URL or a log.

### 2.4. `pair_rejected`
Sent to the initiator if the target peer rejects the connection request. Also sent to the other party of a pending request when the requester sends `leave_pair` or disconnects (message `"Pairing request was cancelled"` or `"Peer disconnected while request was pending"`); in that case `fromSessionId` is the requester. Clients must not rely on `message` text: it is informational only.

A pending request expires 60 seconds after `request_pair` if the target has not answered. Both parties then receive `pair_rejected` with `"reason": "timeout"`, each with `fromSessionId` set to the other party. `reason` is `null` in every other case.
```json
{
  "type": "pair_rejected",
  "fromSessionId": "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d",
  "message": "Peer declined the connection request",
  "reason": null
}
```

### 2.5. `signal`
Relayed WebRTC signaling message from the paired peer.
```json
{
  "type": "signal",
  "fromSessionId": "c3d4e5f6-7a8b-4c0d-9e1f-2a3b4c5d6e7f",
  "signalType": "offer", 
  "payload": {
    "type": "offer",
    "sdp": "v=0\r\no=- 461173... ...",
    "attempt": 1
  }
}
```
`signalType` can be:
- `"offer"`: WebRTC SDP Offer
- `"answer"`: WebRTC SDP Answer
- `"ice-candidate"`: ICE Candidate information

The server relays `payload` without reading it. Clients add `attempt` to it: the number of the connection attempt within the pair, counted from 1 by the initiator. Answers and candidates carry the number of the offer they belong to, and a client ignores those of any other attempt. Every offer after the first starts a new connection. A payload without `attempt` belongs to attempt 1.

### 2.6. `peer_disconnected`
Sent to a paired client when the pair ends because the partner left, closed its tab, was closed by the server, or lost its connection and did not return in time.

When a paired client loses its connection without a deliberate close, the server holds the pair for 60 seconds and says nothing to the partner. Close codes `1000` and `1001` (tab closed) from the client are deliberate; closes by the server for abuse also end the pair at once. During the hold, both clients are unavailable to other requesters. Signals sent to the absent client are lost.
```json
{
  "type": "peer_disconnected",
  "message": "Your peer has disconnected"
}
```

### 2.7. `error`
Sent when a client action fails validation or cannot be completed.
```json
{
  "type": "error",
  "code": "PEER_UNAVAILABLE",
  "message": "Peer is offline, busy, or unavailable"
}
```

Common error codes:
- `PEER_UNAVAILABLE`: Target peer is offline, busy, in another session, or unavailable.
- `INVALID_STATE`: Action not allowed in client's current state.
- `NOT_PAIRED`: Attempted to send a WebRTC signal without an active pair.
- `INVALID_MESSAGE`: Malformed message payload or missing required fields.
- `RATE_LIMITED`: More than 5 `request_pair` messages in a minute. The request was not forwarded and the client's state is unchanged.

### 2.8. `pair_resumed`
Sent to both clients of a pair when one of them returns with `resume_pair`. `peerId` is the partner's current session ID, which changes for the client that stayed.
```json
{
  "type": "pair_resumed",
  "peerId": "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d",
  "peerDisplayName": "Blue Mango#774105"
}
```

### 2.9. `pair_resume_failed`
Answers a `resume_pair` whose token is unknown or whose pair has ended. The connection stays `idle`, and the client can still send `resume_alias`.
```json
{
  "type": "pair_resume_failed"
}
```

---

## 2.10. Limits and close codes

The server closes a connection with one of these codes:

| Code | When |
|---|---|
| `1008` (policy violation) | The client sent more than 30 messages per second on average (burst of 100), more than one invalid message per second (burst of 10), or left 256 server messages unread. |
| `1009` (message too big) | A message was larger than 64 KiB (65536 bytes). It is not processed. |
| `1013` (try again later) | The server already holds 2000 sessions. The socket is closed before `welcome`. |
| `4001` (replaced) | Another connection recovered this connection's alias or resumed its pair. The client must discard its tokens. |
| `4002` (idle) | The connection was `idle` for one hour without sending a message or changing pairing state. The client reconnects only while its tab is visible. |

The server pings every connection every 20 seconds and drops one that does not answer within 20 seconds. Ping answers do not count as activity for `4002`.

Before a connection reaches the server, nginx refuses with HTTP 403 a `/ws` handshake whose `Origin` is not the site's own origin, and with HTTP 429 more than 10 concurrent sockets or 30 handshakes per minute (burst of 20) from one IP. A browser sees either as close code `1006`.

---

## 3. Client-to-Server Messages

### 3.1. `request_pair`
Sent by Peer A to initiate a connection with Peer B by display name or session ID.
```json
{
  "type": "request_pair",
  "target": "Blue Mango#774105"
}
```

### 3.2. `accept_pair`
Sent by Peer B to accept an incoming pairing request.
```json
{
  "type": "accept_pair",
  "fromSessionId": "c3d4e5f6-7a8b-4c0d-9e1f-2a3b4c5d6e7f"
}
```

### 3.3. `reject_pair`
Sent by Peer B to decline an incoming pairing request.
```json
{
  "type": "reject_pair",
  "fromSessionId": "c3d4e5f6-7a8b-4c0d-9e1f-2a3b4c5d6e7f"
}
```

### 3.4. `signal`
Relays WebRTC SDP offers/answers or ICE candidates to the connected partner.
```json
{
  "type": "signal",
  "signalType": "offer",
  "payload": {
    "type": "offer",
    "sdp": "v=0\r\no=- 461173... ...",
    "attempt": 1
  }
}
```

### 3.5. `leave_pair`
Optional message to manually disconnect from the current partner and return to `idle` state without closing the WebSocket connection.
```json
{
  "type": "leave_pair"
}
```

### 3.6. `resume_alias`
Recovers the alias of an earlier connection. A client that holds a token sends it as its first message and ignores the first `welcome`.
```json
{
  "type": "resume_alias",
  "token": "Zk3v0m1Qw8rT5yUeXaBcDfGhJkLnPq2s4t6v8x0z1A7"
}
```
The server answers with a second `welcome`:
- Valid token: it carries the recovered alias and the same token, whose 12-hour limit does not change. If another connection still holds the alias, that connection is closed with `4001`.
- Unknown or expired token: it repeats the alias and token of the first `welcome`.

It is accepted once per connection and only while `idle`; otherwise the server replies `INVALID_STATE`.

If the server is holding a pair for that alias, recovering only the alias ends the pair.

### 3.7. `resume_pair`
Returns to a pair after a lost connection. A client that holds a pair token sends it as its first message, instead of `resume_alias`, and ignores the first `welcome`.
```json
{
  "type": "resume_pair",
  "token": "q7Lr2NcV9sXbTz4KjMh6WfYp1DgRe8UaHo3iBvCx5Zk"
}
```
- Pair still held: the server answers with a second `welcome`, which carries the previous alias even if its token has expired, and sends `pair_resumed` to both clients. The pair token does not change. If the previous socket is still open, it is closed with `4001`.
- Otherwise: the server answers `pair_resume_failed`.

It is accepted once per connection and only while `idle`; otherwise the server replies `INVALID_STATE`.
