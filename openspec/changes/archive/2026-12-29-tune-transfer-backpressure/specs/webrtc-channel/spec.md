# Spec Delta

## MODIFIED Requirements

### Requirement: Send backpressure
Sending SHALL pause while the data channel buffers more than 512 KB and resume when it drains to 256 KB. A closed channel SHALL fail the send instead of hanging.

#### Scenario: Channel closes while paused
- **WHEN** the channel closes during a backpressure wait
- **THEN** the pending send rejects with an error
