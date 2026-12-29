# Spec Delta

## ADDED Requirements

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
