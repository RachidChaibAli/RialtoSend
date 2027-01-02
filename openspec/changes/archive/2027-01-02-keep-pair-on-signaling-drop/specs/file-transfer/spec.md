# Spec Delta

## ADDED Requirements

### Requirement: Transfers continue without signaling
A transfer SHALL continue while either client has no connection to the signaling server, as long as the pair has not ended and the direct connection works. Starting, accepting and cancelling offers SHALL also keep working in that state.

#### Scenario: Short signaling drop during a transfer
- **WHEN** the receiver loses its WebSocket during a transfer, the direct connection stays up and the receiver resumes the pair within 60 seconds
- **THEN** the transfer continues without restarting and the file completes with every byte

#### Scenario: Signaling server unreachable for both
- **WHEN** both clients lose their WebSockets and the direct connection still works
- **THEN** the transfer continues while they try to reconnect

#### Scenario: New offer while offline
- **WHEN** a paired user sends files while the WebSocket is down and the direct connection is up
- **THEN** the offer reaches the other user, who can accept it
