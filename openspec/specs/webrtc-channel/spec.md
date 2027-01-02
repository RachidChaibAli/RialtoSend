# webrtc-channel Specification

## Purpose
Establish and maintain the direct WebRTC connection between paired browsers.

## Requirements

### Requirement: Direct connection only
The client SHALL configure only STUN ICE servers and SHALL NOT configure TURN or any relay.

#### Scenario: Peer connection created
- **WHEN** a pair session starts
- **THEN** every configured ICE server URL uses the `stun:` scheme

### Requirement: Two ordered channels
The initiator SHALL create ordered channels `p2p-control` (JSON) and `p2p-data` (binary `arraybuffer`) and send the SDP offer; the receiver SHALL bind incoming channels by label and answer.

#### Scenario: Initiator
- **WHEN** `pair_accepted` arrives with `initiator` true
- **THEN** both channels are created and an offer is sent

### Requirement: Early ICE candidates
Remote candidates received before the remote description is set SHALL be queued and applied once it is set.

#### Scenario: Candidate before description
- **WHEN** a candidate arrives before the offer or answer is applied
- **THEN** it is queued and added afterwards

### Requirement: Send backpressure
Sending SHALL pause while the data channel buffers more than 512 KB and resume when it drains to 256 KB. A closed channel SHALL fail the send instead of hanging.

#### Scenario: Channel closes while paused
- **WHEN** the channel closes during a backpressure wait
- **THEN** the pending send rejects with an error

### Requirement: Chunk size limit
Chunks SHALL NOT exceed the lower of 64 KiB and the SCTP maximum message size.

#### Scenario: Large SCTP limit
- **WHEN** the transport reports a maximum above 64 KiB
- **THEN** 64 KiB is used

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

### Requirement: Independent STUN destinations
The client SHALL configure at least three STUN servers run by different operators, so that a NAT that assigns a port per destination shows more than one port.

#### Scenario: Peer connection created
- **WHEN** a pair session starts
- **THEN** the configured STUN URLs belong to at least three operators and no host is repeated

#### Scenario: One STUN server does not answer
- **WHEN** a STUN server fails and another one answers
- **THEN** the connection attempt continues and no error is shown

### Requirement: Port prediction for symmetric NAT
When the remote peer's server-reflexive UDP candidates show two or more different ports for the same IPv4 address, the client SHALL also try the 10 ports below and the 10 ports above each of those ports, on that same address. Predicted candidates SHALL have a lower priority than every candidate received from the peer, SHALL NOT repeat a port already tried on that address, SHALL stay within ports 1024-65535 and SHALL NOT exceed 64 per connection.

#### Scenario: Symmetric NAT detected
- **WHEN** remote candidates arrive for one IPv4 address with ports 49396 and 51724
- **THEN** the client also tries ports 49386-49406 and 51714-51734 on that address, without repeating the two received ports

#### Scenario: Another port arrives later
- **WHEN** a symmetric NAT was already detected and a candidate with a new port arrives for that address
- **THEN** the ports around it that were not tried yet are added, up to the limit

#### Scenario: Remote NAT is not symmetric
- **WHEN** every server-reflexive candidate of the remote peer has the same address and port
- **THEN** no predicted candidate is added

#### Scenario: Candidates that are not predicted
- **WHEN** remote candidates are host candidates, TCP candidates or IPv6 candidates
- **THEN** they are used as received and do not cause predictions

#### Scenario: Limit reached
- **WHEN** the predictions would exceed 64 in one connection
- **THEN** the extra ones are not added and the candidates received from the peer are still used

#### Scenario: Candidates arrive before the remote description
- **WHEN** the candidates that reveal a symmetric NAT were queued before the offer or answer was applied
- **THEN** the predicted candidates are added after the description is applied

#### Scenario: Predicted candidate rejected
- **WHEN** the browser refuses a predicted candidate
- **THEN** the failure is logged and the connection attempt continues

#### Scenario: New pair
- **WHEN** a new pair session starts
- **THEN** the ports seen and predicted in the previous session are forgotten

#### Scenario: Prediction misses
- **WHEN** no received or predicted candidate gives a direct route
- **THEN** the connection fails with the existing "no direct connection" error and no relay is used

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
