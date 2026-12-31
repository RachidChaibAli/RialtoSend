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
The client SHALL wait 6 seconds for a `disconnected` connection to recover before leaving the pair, and SHALL leave immediately on `failed`.

#### Scenario: Recovery within grace period
- **WHEN** the connection returns to `connected` within 6 seconds
- **THEN** the session continues

#### Scenario: Terminal failure
- **WHEN** the connection state becomes `failed`
- **THEN** the client leaves the pair, marks active transfers failed while keeping finished ones, and shows an error

#### Scenario: No direct route
- **WHEN** the connection reaches `failed` without ever having been `connected`
- **THEN** the error says that no direct connection is possible between the two networks

### Requirement: Signaling failures reach the UI
A remote offer or answer that cannot be applied, or a local offer that cannot be created, SHALL leave the pair and show an error. A single ICE candidate that cannot be added SHALL only be logged.

#### Scenario: Invalid remote description
- **WHEN** `setRemoteDescription` rejects
- **THEN** the client sends `leave_pair` and shows an error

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
