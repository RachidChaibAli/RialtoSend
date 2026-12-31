# Spec Delta

## MODIFIED Requirements

### Requirement: Session identity
The server SHALL assign each WebSocket connection on `/ws` a unique `sessionId` and a display name of the form `Adjective Noun#NNNNNN`, with the six digits drawn from a cryptographically secure random source, and SHALL send them in a `welcome` message together with an alias token for that display name.

#### Scenario: Client connects
- **WHEN** a client opens a WebSocket to `/ws`
- **THEN** it receives `welcome` with `sessionId`, a `displayName` such as `Swift Otter#048213` and an `aliasToken`

### Requirement: Automatic reconnection
The client SHALL reconnect after an unexpected socket close with exponential backoff from 1 s up to 30 s, and SHALL reset its pairing and transfer state while disconnected. When its tab becomes visible while it waits to reconnect, it SHALL reconnect at once.

#### Scenario: Server connection drops
- **WHEN** the WebSocket closes without an explicit disconnect
- **THEN** the client clears the session and schedules a reconnection

#### Scenario: Return to the tab
- **WHEN** the socket closed while the tab was hidden and the user returns to it during the backoff delay
- **THEN** the client reconnects without waiting for the rest of the delay

#### Scenario: Tab shown while connected
- **WHEN** the tab becomes visible and the socket is open or connecting
- **THEN** the client opens no other connection

## ADDED Requirements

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
When a valid token names an alias that another connection holds, the server SHALL give the alias to the new connection and close the older one with code 4001. The older connection's peer SHALL be notified as for any disconnection. A client closed with 4001 SHALL discard its token, tell the user and reconnect with a new alias.

#### Scenario: Old socket not yet detected as dead
- **WHEN** a phone reconnects while the server still holds its previous socket
- **THEN** the new connection keeps the alias and the old one is removed

#### Scenario: No takeover loop
- **WHEN** an open client is closed with 4001
- **THEN** it reconnects with a new alias and does not take the old one back

### Requirement: One tab per alias
A client SHALL NOT present a token that another open tab of the same browser is using.

#### Scenario: Duplicated tab
- **WHEN** the user duplicates a tab that is connected
- **THEN** the copy gets its own alias and the original keeps its alias, pairing and transfer

### Requirement: Unresponsive connections
The server SHALL check every 20 seconds that each connection responds, and SHALL drop one that does not answer within 20 seconds, as for any disconnection.

#### Scenario: Device loses its network
- **WHEN** a client disappears without closing its socket
- **THEN** within about 40 seconds its session is removed and its peer, if any, is notified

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
