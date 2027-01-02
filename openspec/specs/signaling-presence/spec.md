# signaling-presence Specification

## Purpose
Register browser clients over WebSocket, give each an identity, and protect the signaling server from bad input.

## Requirements

### Requirement: Session identity
The server SHALL assign each WebSocket connection on `/ws` a unique `sessionId` and a display name of the form `Adjective Noun#NNNNNN`, with the six digits drawn from a cryptographically secure random source, and SHALL send them in a `welcome` message together with an alias token for that display name.

#### Scenario: Client connects
- **WHEN** a client opens a WebSocket to `/ws`
- **THEN** it receives `welcome` with `sessionId`, a `displayName` such as `Swift Otter#048213` and an `aliasToken`

### Requirement: Message validation
The server SHALL close the connection with code 1009 when a client sends a frame larger than 64 KiB, without processing it. It SHALL reject non-JSON or schema-invalid messages with error code `INVALID_MESSAGE` and SHALL keep the connection open. Rejected messages SHALL NOT be logged with their content.

#### Scenario: Oversized payload
- **WHEN** a client sends a message larger than 65536 bytes
- **THEN** the server closes the connection with code 1009 and does not process the message

#### Scenario: Unknown message type
- **WHEN** a client sends JSON with a missing or unknown `type`
- **THEN** the server replies `INVALID_MESSAGE`

### Requirement: Automatic reconnection
The client SHALL reconnect after an unexpected socket close with exponential backoff from 1 s up to 30 s. It SHALL reset its pairing and transfer state while disconnected, unless it is paired and its direct connection had been established: then it SHALL keep both and try to resume the pair. When its tab becomes visible while it waits to reconnect, it SHALL reconnect at once.

#### Scenario: Server connection drops
- **WHEN** the WebSocket closes without an explicit disconnect and the client is not paired
- **THEN** the client clears the session and schedules a reconnection

#### Scenario: Server connection drops while paired
- **WHEN** the WebSocket closes unexpectedly and the pair's direct connection had been established
- **THEN** the client keeps its alias, pair and transfers, and schedules a reconnection to resume the pair

#### Scenario: Drop before the direct connection is ready
- **WHEN** the WebSocket closes while the pair is still setting up its direct connection
- **THEN** the client ends the pair and schedules a reconnection

#### Scenario: Pair cannot be resumed
- **WHEN** the client reconnects and the server no longer holds its pair
- **THEN** the client ends the pair, marks its active transfers failed, shows that the connection was lost and recovers its alias if it is still valid

#### Scenario: Direct connection lost while offline
- **WHEN** the direct connection is lost for good while the WebSocket is down
- **THEN** the client ends the pair and does not resume it when it reconnects, and the partner is notified at that moment

#### Scenario: Server refuses the client
- **WHEN** the server closes a paired client with 1008, 1009 or 4001
- **THEN** the client ends the pair at once and shows the error for that code

#### Scenario: Server full during a reconnection
- **WHEN** a client that is trying to resume its pair is closed with 1013
- **THEN** it keeps the pair and its transfers and keeps trying

#### Scenario: Return to the tab
- **WHEN** the socket closed while the tab was hidden and the user returns to it during the backoff delay
- **THEN** the client reconnects without waiting for the rest of the delay

#### Scenario: Tab shown while connected
- **WHEN** the tab becomes visible and the socket is open or connecting
- **THEN** the client opens no other connection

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

### Requirement: Alias kept across reconnections
A client SHALL be able to recover its alias on a new connection by presenting its alias token. The server SHALL answer with a second `welcome` that carries the recovered alias. If the token is not valid, that `welcome` SHALL carry the alias already assigned to the new connection. The client SHALL show only the alias of the second `welcome`.

#### Scenario: Return after sharing
- **WHEN** a client loses its socket and reconnects 10 minutes after its alias was assigned
- **THEN** it has the same alias, and a pairing link shared earlier reaches it

#### Scenario: Page reload
- **WHEN** the user reloads the tab before its token expires
- **THEN** the client keeps its alias

#### Scenario: Server restarted
- **WHEN** a client presents a token issued before the server restarted
- **THEN** it gets a new alias and no error is shown

#### Scenario: Token presented late
- **WHEN** a client presents a token while it is not `idle`, or for the second time on one connection
- **THEN** the server replies `INVALID_STATE` and its alias does not change

### Requirement: Alias token lifetime
An alias token SHALL be valid while its connection is open and for one hour after that connection closes, but SHALL NOT be valid for more than 12 hours from when its alias was assigned. Recovering the alias SHALL NOT extend the 12 hours. An alias SHALL NOT change while its connection stays open.

#### Scenario: Away for less than one hour
- **WHEN** a client that was connected for 3 hours reconnects 59 minutes after its connection closed
- **THEN** it keeps its alias

#### Scenario: Away for more than one hour
- **WHEN** a client reconnects 61 minutes after its connection closed
- **THEN** it gets a new alias and a new token

#### Scenario: Maximum age
- **WHEN** a client that has recovered its alias several times reconnects more than 12 hours after the alias was assigned
- **THEN** it gets a new alias and a new token, however short its absence was

#### Scenario: Connected past the maximum age
- **WHEN** a client stays connected for more than 12 hours
- **THEN** its alias does not change during that connection

### Requirement: Alias reservation
The server SHALL NOT assign to a new client an alias that an open connection holds or whose token is still valid. The alias SHALL be released when neither is true.

#### Scenario: Owner away
- **WHEN** a client disconnects and other clients connect within the hour
- **THEN** none of them is assigned its alias

#### Scenario: Token expired while connected
- **WHEN** a client stays connected for more than 12 hours and other clients connect
- **THEN** none of them is assigned its alias

#### Scenario: Close after the maximum age
- **WHEN** that client's connection closes for any reason and it reconnects
- **THEN** its previous alias is released and it gets a new alias and a new token

### Requirement: Reservation limit
The server SHALL remember at most 100,000 alias tokens. When a new one would exceed the limit, it SHALL forget the client that has been away the longest. An open connection SHALL keep its alias even if its token is forgotten.

#### Scenario: Limit reached
- **WHEN** 100,000 tokens are remembered and another client connects
- **THEN** the client gets an alias and a token, and the token of the client that has been away the longest stops being valid

### Requirement: Alias token protection
Alias tokens SHALL be unpredictable values from a cryptographically secure random source. The server SHALL accept only tokens that it issued itself, and knowing an alias SHALL NOT be enough to recover it. Neither side SHALL put a token in a URL or a log.

#### Scenario: Unknown token
- **WHEN** a client presents a token that the server did not issue
- **THEN** it keeps the alias already assigned to its new connection

#### Scenario: Debug logs
- **WHEN** full client logs are enabled and the alias is recovered
- **THEN** no log entry contains the token

### Requirement: Replaced connection
When a valid token names an alias that another connection holds, the server SHALL give the alias to the new connection and close the older one with code 4001. If the alias was recovered with an alias token, the older connection's pair SHALL end and its peer SHALL be notified; if the pair was resumed with a pair token, the pair SHALL continue on the new connection. A client closed with 4001 SHALL discard its token, tell the user and reconnect with a new alias.

#### Scenario: Old socket not yet detected as dead
- **WHEN** a phone reconnects while the server still holds its previous socket
- **THEN** the new connection keeps the alias and the old one is removed

#### Scenario: Alias recovered while its pair is held
- **WHEN** a client that no longer has its pair token recovers its alias while the server holds its pair
- **THEN** the pair ends at once and the partner receives `peer_disconnected`

#### Scenario: No takeover loop
- **WHEN** an open client is closed with 4001
- **THEN** it reconnects with a new alias and does not take the old one back

### Requirement: One tab per alias
A client SHALL NOT present a token that another open tab of the same browser is using.

#### Scenario: Duplicated tab
- **WHEN** the user duplicates a tab that is connected
- **THEN** the copy gets its own alias and the original keeps its alias, pairing and transfer

### Requirement: Unresponsive connections
The server SHALL check every 20 seconds that each connection responds, and SHALL drop one that does not answer within 20 seconds, as for any lost connection.

#### Scenario: Device loses its network
- **WHEN** an unpaired client disappears without closing its socket
- **THEN** within about 40 seconds its session is removed

#### Scenario: Paired device loses its network
- **WHEN** a paired client disappears without closing its socket
- **THEN** within about 40 seconds the server starts holding its pair, and notifies the partner if the client does not return in time

### Requirement: Idle connections
The server SHALL close with code 4002 a connection that has been `idle` for one hour without sending a message or changing pairing state. Keepalive answers SHALL NOT count as activity. A paired connection SHALL NOT be closed for being idle.

#### Scenario: Open socket that does nothing
- **WHEN** a client answers keepalives but does nothing else for one hour
- **THEN** the server closes its connection with 4002 and frees its place

#### Scenario: Long transfer
- **WHEN** two paired clients transfer files for more than one hour without signaling messages
- **THEN** neither connection is closed for being idle

### Requirement: Reconnection after an idle close
A client closed with 4002 SHALL reconnect at once if its tab is visible. Otherwise it SHALL wait, without retrying, until the tab becomes visible.

#### Scenario: Forgotten tab
- **WHEN** a hidden tab is closed with 4002
- **THEN** it does not reconnect until the user returns to it

#### Scenario: Visible tab
- **WHEN** a visible tab is closed with 4002
- **THEN** it reconnects at once with the same alias, unless the alias is older than 12 hours, and shows no error

### Requirement: Faster reconnection while paired
While it holds a pair, the client SHALL wait at most 5 seconds between reconnection attempts. Paired or not, when the browser reports that the network is available while the client waits to reconnect, it SHALL reconnect at once.

#### Scenario: Network returns
- **WHEN** the browser reports that it is online during the backoff delay
- **THEN** the client reconnects without waiting for the rest of the delay

#### Scenario: Several failed attempts while paired
- **WHEN** a paired client fails to reconnect many times in a row
- **THEN** the wait before each new attempt is never longer than 5 seconds
