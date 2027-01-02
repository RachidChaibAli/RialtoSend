# peer-pairing Specification

## Purpose
Let two connected clients agree to form an exclusive pair and relay signaling between them.

## Requirements

### Requirement: Pairing request
The server SHALL accept `request_pair` only from an `idle` client, targeting another `idle` client by session ID or case-insensitive display name. The requester becomes `outgoing_request` and the target `incoming_request`.

#### Scenario: Valid request
- **WHEN** an idle client requests an idle target
- **THEN** the target receives `incoming_request` with the requester's ID and name

#### Scenario: Requester is busy
- **WHEN** a non-idle client sends `request_pair`
- **THEN** the server replies `INVALID_STATE`

#### Scenario: Target unavailable
- **WHEN** the target is offline, busy or the requester itself
- **THEN** the server replies `PEER_UNAVAILABLE`

### Requirement: Explicit consent
A pair SHALL form only when the target sends `accept_pair` for the pending requester. Both receive `pair_accepted`, with `initiator` true for the requester and false for the target.

#### Scenario: Accept
- **WHEN** the target accepts the pending request
- **THEN** both clients become `paired`

#### Scenario: Reject
- **WHEN** the target sends `reject_pair`
- **THEN** the requester receives `pair_rejected` and both become `idle`

#### Scenario: Accept without a matching request
- **WHEN** a client accepts a request that is not pending
- **THEN** the server replies `INVALID_STATE`

### Requirement: Leave and disconnect
On `leave_pair`, or when a client closes its socket deliberately, the server SHALL at once return the other party to `idle` and notify it: `peer_disconnected` if paired, `pair_rejected` if the request was still pending. Losing the socket in any other way SHALL have the same effect while a request is pending, and SHALL hold the pair if the clients are paired. Closes that the server starts because of abuse limits SHALL count as deliberate.

#### Scenario: Paired peer closes its tab
- **WHEN** a paired client closes its tab and its browser reports a deliberate close
- **THEN** its partner receives `peer_disconnected` at once

#### Scenario: Paired peer breaks a limit
- **WHEN** the server closes a paired client for exceeding an abuse limit
- **THEN** its partner receives `peer_disconnected` at once and the pair cannot be resumed

#### Scenario: Paired peer drops
- **WHEN** a paired client loses its connection without a deliberate close
- **THEN** the pair is held and its partner receives `peer_disconnected` only if the client does not return in time

#### Scenario: Requester cancels while pending
- **WHEN** a client with a pending request leaves or disconnects
- **THEN** the other party receives `pair_rejected`

### Requirement: Signaling relay
The server SHALL forward `offer`, `answer` and `ice-candidate` signals only between paired clients.

#### Scenario: Signal without a pair
- **WHEN** an unpaired client sends `signal`
- **THEN** the server replies `NOT_PAIRED`

### Requirement: Pending request timeout
A pending pairing request SHALL expire 60 seconds after it was sent if the target has neither accepted nor rejected it. Both clients SHALL then return to `idle` and receive `pair_rejected` with `reason: "timeout"`, and each SHALL show that the request expired.

#### Scenario: Target does not answer
- **WHEN** 60 seconds pass after `request_pair` without `accept_pair` or `reject_pair`
- **THEN** both clients receive `pair_rejected` with `reason: "timeout"`, become `idle`, and the target's prompt closes

#### Scenario: Answer before the timeout
- **WHEN** the target accepts within 60 seconds
- **THEN** the pair forms and no timeout fires later

### Requirement: Pairing request rate limit
The server SHALL allow each connection 5 `request_pair` messages per minute, with a burst of 5. A request over the limit SHALL get error code `RATE_LIMITED`, SHALL NOT reach any target, and SHALL leave the requester's state unchanged; the client SHALL show a rate-limit error.

#### Scenario: Alias guessing
- **WHEN** a client sends a sixth `request_pair` within a minute
- **THEN** it receives `RATE_LIMITED` and no target receives `incoming_request`

### Requirement: Slow peer isolation
Relaying a message to a client SHALL NOT block the sender. A client that stops reading its socket until 256 messages are waiting for it SHALL be disconnected with code 1008 and handled like any other disconnect.

#### Scenario: Partner stops reading
- **WHEN** a paired client stops reading its socket while its partner keeps sending signals
- **THEN** the partner's messages are accepted without delay, and once 256 messages are waiting the silent client is disconnected and the partner receives `peer_disconnected`

### Requirement: Pair held after a lost connection
When a paired client's socket is lost without a deliberate close, the server SHALL hold the pair for 60 seconds. During that time neither client SHALL be available to other requesters, and the held client SHALL count towards the session cap. If the client has not returned when the time ends, the server SHALL end the pair and notify the partner if it is connected.

#### Scenario: Short drop
- **WHEN** a paired client loses its network and its socket closes
- **THEN** the partner does not receive `peer_disconnected` and the pair is held

#### Scenario: Client does not return
- **WHEN** 60 seconds pass after the server lost the client's socket
- **THEN** the partner receives `peer_disconnected` and becomes `idle`, and the absent client's session is removed

#### Scenario: Both clients drop
- **WHEN** both clients of a pair lose their sockets and only one returns in time
- **THEN** the one that returned is still paired, and it receives `peer_disconnected` when the other's 60 seconds end

#### Scenario: Partner leaves during the hold
- **WHEN** the connected client sends `leave_pair` while its partner is absent
- **THEN** the pair ends at once and the absent client can no longer resume it

### Requirement: Resume a pair
A client SHALL be able to return to its held pair by sending `resume_pair` with its pair token on a new connection. The server SHALL give that connection the alias and the pairing of the previous one and SHALL send `pair_resumed` to both clients. The server SHALL accept `resume_pair` once per connection and only while it is `idle`.

#### Scenario: Return in time
- **WHEN** a client reconnects 20 seconds after its drop and sends its pair token
- **THEN** it gets a `welcome` with its previous alias, both clients receive `pair_resumed`, and signals are relayed between them again

#### Scenario: Old socket not yet detected as dead
- **WHEN** a client resumes its pair while the server still holds its previous socket open
- **THEN** the new connection takes the pair, the old socket is closed with 4001, and the partner does not receive `peer_disconnected`

#### Scenario: Several drops
- **WHEN** a client that has already resumed its pair drops again and returns in time
- **THEN** it resumes the pair again with the same token

#### Scenario: Pair no longer held
- **WHEN** a client presents a token that is unknown or whose pair has ended
- **THEN** it receives `pair_resume_failed`, stays `idle` and can still recover its alias

#### Scenario: Pair older than the alias limit
- **WHEN** a client whose alias was assigned more than 12 hours ago drops and resumes its pair in time
- **THEN** it returns to the pair and keeps its alias for that connection

#### Scenario: Token presented late
- **WHEN** a client sends `resume_pair` while it is not `idle`, or for the second time on one connection
- **THEN** the server replies `INVALID_STATE` and its pairing does not change

### Requirement: Pair token protection
Each client of a pair SHALL receive its own pair token in `pair_accepted`. Pair tokens SHALL be unpredictable values from a cryptographically secure random source and SHALL stop being valid when the pair ends. The client SHALL keep its token only in memory. Neither side SHALL put a token in a URL or a log, or send it to the other client.

#### Scenario: Different tokens
- **WHEN** a pair forms
- **THEN** each client receives a different token, and neither receives the other's

#### Scenario: Debug logs
- **WHEN** full client logs are enabled and a pair is formed and resumed
- **THEN** no log entry contains a pair token
