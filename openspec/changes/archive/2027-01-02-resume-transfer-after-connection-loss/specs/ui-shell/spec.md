# Spec Delta

## ADDED Requirements

### Requirement: Reconnecting state
From the moment an established direct connection is interrupted until it recovers or the pair ends, both devices SHALL show an amber "Reconnecting…" state in the header and next to the other device's alias, with a short explanation that transfers will continue. The change SHALL be announced through a live region. Sending new files SHALL be disabled, and disconnecting SHALL stay available.

#### Scenario: Wi-Fi lost during a transfer
- **WHEN** the direct connection is interrupted
- **THEN** both devices show "Reconnecting…" in amber, and no error is shown while the recovery lasts

#### Scenario: Connection recovered
- **WHEN** the connection is recovered
- **THEN** the header shows the direct connection as active again and the explanation disappears

#### Scenario: Recovery fails
- **WHEN** the recovery ends without a connection
- **THEN** the reconnecting state is replaced by the error that says that the connection was lost

### Requirement: Paused transfers
While the direct connection is interrupted, a file that was transferring SHALL show as paused, with its progress and without speed or time left. It can still be cancelled. After it resumes, speed and time left SHALL NOT count the paused time.

#### Scenario: Transfer during the interruption
- **WHEN** the connection is interrupted at 40% of a file
- **THEN** both sides show the file as paused, and it continues from about the same percentage after the recovery

#### Scenario: Speed after a pause
- **WHEN** a transfer resumes after a 30 second interruption
- **THEN** the speed shown reflects the data sent since it resumed

## MODIFIED Requirements

### Requirement: Honest connection status
The header SHALL show a direct connection as active only when the WebRTC connection is `connected`; while paired but not yet connected for the first time it SHALL show a connecting state, and while an established connection is interrupted it SHALL show a reconnecting state. A pending outgoing request SHALL be cancellable.

#### Scenario: Paired, ICE still negotiating
- **WHEN** the pair is accepted but WebRTC is not yet connected
- **THEN** the header shows "connecting" and sending files is disabled

#### Scenario: Established connection interrupted
- **WHEN** a pair that was connected loses its direct connection
- **THEN** the header shows "reconnecting", not "connecting", and sending files is disabled
