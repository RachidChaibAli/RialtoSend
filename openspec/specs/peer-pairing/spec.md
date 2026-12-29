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
On `leave_pair` or socket loss the server SHALL return the other party to `idle` and notify it: `peer_disconnected` if paired, `pair_rejected` if the request was still pending.

#### Scenario: Paired peer drops
- **WHEN** a paired client disconnects
- **THEN** its partner receives `peer_disconnected`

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
