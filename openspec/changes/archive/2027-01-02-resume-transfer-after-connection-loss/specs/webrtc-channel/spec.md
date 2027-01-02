# Spec Delta

## ADDED Requirements

### Requirement: Rebuild a lost connection
While a lost connection is being recovered and both clients can signal, the pair's initiator SHALL start a new direct connection with new channels, and the other client SHALL replace its previous connection when the offer arrives. An attempt that has not connected after 10 seconds, or that fails, SHALL be replaced by a new one until the recovery ends. Every attempt SHALL follow the same rules as a first connection, including no relay.

#### Scenario: Wi-Fi off for 20 seconds
- **WHEN** a client loses its network for 20 seconds and then gets it back
- **THEN** both clients resume signaling, build a new connection and stay paired

#### Scenario: Change of network
- **WHEN** a phone moves from Wi-Fi to mobile data and a direct route exists from the new network
- **THEN** the new connection uses the new network and the pair continues

#### Scenario: Attempt without an answer
- **WHEN** the initiator sends an offer while the other client is absent
- **THEN** the initiator starts a new attempt later, and at once when it is told that the other client has returned

#### Scenario: Invalid description during the recovery
- **WHEN** an offer or answer of a recovery attempt cannot be applied
- **THEN** the failure is logged and a later attempt can still succeed

### Requirement: Recovery time limit
A recovery SHALL last at most 60 seconds from when the client noticed the loss. If there is no connection by then, the client SHALL leave the pair, mark its active transfers failed and show that the connection was lost. A recovery SHALL end earlier when the pair ends for any other reason.

#### Scenario: No direct route from the new network
- **WHEN** no attempt connects within 60 seconds
- **THEN** both clients leave the pair and show that the direct connection was lost

#### Scenario: The other client leaves
- **WHEN** the other client closes its tab or leaves the pair during the recovery
- **THEN** the recovery stops at once and the client shows that the other device disconnected

#### Scenario: User leaves
- **WHEN** the user disconnects during the recovery
- **THEN** the pair ends and no more attempts are made

### Requirement: Signals of earlier attempts
Every signal SHALL identify the connection attempt it belongs to. A client SHALL ignore answers and candidates of any attempt other than its current one.

#### Scenario: Late answer
- **WHEN** the answer to the first attempt arrives after the initiator has started the second
- **THEN** it is ignored and the second attempt continues

### Requirement: Unresponsive signaling during a recovery
If a client's signaling socket looks open but it receives no signal from the other client for 10 seconds during a recovery, the client SHALL replace the socket and resume the pair on the new one, at most once per recovery.

#### Scenario: Dead socket that looks open
- **WHEN** a phone changes network and its browser does not report that the old socket is dead
- **THEN** the client opens a new socket, resumes the pair and the recovery continues

## MODIFIED Requirements

### Requirement: Connection loss recovery
The client SHALL wait 6 seconds for a `disconnected` connection to recover by itself. If it does not, or at once if an established connection becomes `failed` or its channels close, the client SHALL keep the pair and start recovering the connection. A connection that fails before it was ever established SHALL end the pair.

#### Scenario: Recovery within grace period
- **WHEN** the connection returns to `connected` within 6 seconds
- **THEN** the session continues on the same connection

#### Scenario: Other client returns during the grace period
- **WHEN** the client is told that the other one has returned to the pair while the connection is `disconnected`
- **THEN** it starts the recovery without waiting for the rest of the 6 seconds

#### Scenario: Terminal failure
- **WHEN** the state of an established connection becomes `failed`
- **THEN** the client keeps the pair and starts recovering the connection

#### Scenario: No direct route
- **WHEN** the connection reaches `failed` without ever having been `connected`
- **THEN** the client leaves the pair and the error says that no direct connection is possible between the two networks

### Requirement: Signaling failures reach the UI
While the first connection of a pair is being set up, a remote offer or answer that cannot be applied, or a local offer that cannot be created, SHALL leave the pair and show an error. During a recovery, it SHALL end only that attempt. A single ICE candidate that cannot be added SHALL only be logged.

#### Scenario: Invalid remote description
- **WHEN** `setRemoteDescription` rejects during the first connection
- **THEN** the client sends `leave_pair` and shows an error

#### Scenario: Invalid remote description during a recovery
- **WHEN** `setRemoteDescription` rejects during a recovery
- **THEN** the client keeps the pair and the recovery continues
