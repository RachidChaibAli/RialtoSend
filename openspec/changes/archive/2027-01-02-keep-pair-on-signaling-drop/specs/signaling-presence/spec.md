# Spec Delta

## ADDED Requirements

### Requirement: Faster reconnection while paired
While it holds a pair, the client SHALL wait at most 5 seconds between reconnection attempts. Paired or not, when the browser reports that the network is available while the client waits to reconnect, it SHALL reconnect at once.

#### Scenario: Network returns
- **WHEN** the browser reports that it is online during the backoff delay
- **THEN** the client reconnects without waiting for the rest of the delay

#### Scenario: Several failed attempts while paired
- **WHEN** a paired client fails to reconnect many times in a row
- **THEN** the wait before each new attempt is never longer than 5 seconds

## MODIFIED Requirements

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

### Requirement: Unresponsive connections
The server SHALL check every 20 seconds that each connection responds, and SHALL drop one that does not answer within 20 seconds, as for any lost connection.

#### Scenario: Device loses its network
- **WHEN** an unpaired client disappears without closing its socket
- **THEN** within about 40 seconds its session is removed

#### Scenario: Paired device loses its network
- **WHEN** a paired client disappears without closing its socket
- **THEN** within about 40 seconds the server starts holding its pair, and notifies the partner if the client does not return in time
