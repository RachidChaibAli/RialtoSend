# signaling-presence Specification

## Purpose
Register browser clients over WebSocket, give each an identity, and protect the signaling server from bad input.

## Requirements

### Requirement: Session identity
The server SHALL assign each WebSocket connection on `/ws` a unique `sessionId` and a display name of the form `Adjective Noun#NNNNNN`, with the six digits drawn from a cryptographically secure random source, and SHALL send them in a `welcome` message.

#### Scenario: Client connects
- **WHEN** a client opens a WebSocket to `/ws`
- **THEN** it receives `welcome` with `sessionId` and a `displayName` such as `Swift Otter#048213`

### Requirement: Message validation
The server SHALL close the connection with code 1009 when a client sends a frame larger than 64 KiB, without processing it. It SHALL reject non-JSON or schema-invalid messages with error code `INVALID_MESSAGE` and SHALL keep the connection open. Rejected messages SHALL NOT be logged with their content.

#### Scenario: Oversized payload
- **WHEN** a client sends a message larger than 65536 bytes
- **THEN** the server closes the connection with code 1009 and does not process the message

#### Scenario: Unknown message type
- **WHEN** a client sends JSON with a missing or unknown `type`
- **THEN** the server replies `INVALID_MESSAGE`

### Requirement: Automatic reconnection
The client SHALL reconnect after an unexpected socket close with exponential backoff from 1 s up to 30 s, and SHALL reset its pairing and transfer state while disconnected.

#### Scenario: Server connection drops
- **WHEN** the WebSocket closes without an explicit disconnect
- **THEN** the client clears the session and schedules a reconnection

### Requirement: No silent drops while offline
The client SHALL NOT queue signaling messages. When a user action cannot be sent because the socket is not open, the client SHALL keep its previous state and show an error.

#### Scenario: Pair request while reconnecting
- **WHEN** the user requests a pair while the socket is closed
- **THEN** the client stays `idle` and shows that the server is unreachable

### Requirement: Session cap
The server SHALL hold at most 2000 concurrent sessions. A connection over the cap SHALL be closed with code 1013 before it receives `welcome`, and the client SHALL show that the server is busy and keep reconnecting with its usual backoff.

#### Scenario: Server full
- **WHEN** 2000 sessions are open and another client connects
- **THEN** that client's socket is closed with 1013, it shows a server-busy error, and the existing sessions are unaffected

### Requirement: Message rate limit per connection
The server SHALL allow each connection 30 messages per second on average, with a burst of 100. A connection that exceeds it SHALL be closed with code 1008, and the client SHALL show a rate-limit error.

#### Scenario: ICE candidate burst
- **WHEN** a client sends 40 signals within one second after pairing
- **THEN** every signal is relayed

#### Scenario: Message flood
- **WHEN** a client keeps sending well over 30 messages per second
- **THEN** the server closes its connection with 1008 and the client shows a rate-limit error

### Requirement: Invalid message limit
The server SHALL allow each connection one invalid message per second on average, with a burst of 10. A connection that exceeds it SHALL be closed with code 1008.

#### Scenario: Repeated malformed messages
- **WHEN** a client sends 11 malformed messages in a row
- **THEN** the first 10 get `INVALID_MESSAGE` and the connection is then closed with 1008
