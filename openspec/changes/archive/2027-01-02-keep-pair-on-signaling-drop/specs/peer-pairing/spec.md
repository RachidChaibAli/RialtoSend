# Spec Delta

## ADDED Requirements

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

## MODIFIED Requirements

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
