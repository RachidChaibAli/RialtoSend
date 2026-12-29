# Spec Delta

## ADDED Requirements

### Requirement: Control message validation
Each side SHALL check every control message from the peer against the shape of its type before acting on it. A message that is not JSON, has an unknown `type` or does not match its type's shape SHALL be logged and ignored, without changing any transfer.

#### Scenario: Malformed control message
- **WHEN** the peer sends `{"type": "file_accept"}` without an `offerId`
- **THEN** the message is logged and ignored, and no transfer starts

#### Scenario: Unknown control message
- **WHEN** the peer sends a control message with an unknown `type`
- **THEN** it is logged and ignored

### Requirement: Offer limits
An offer SHALL list 1 to 10000 files. Each file name SHALL be 1 to 1024 characters, each size a non-negative safe integer, and `totalBytes` SHALL equal the sum of the sizes. The receiver SHALL answer an offer outside these limits with `file_reject` and `code: "invalid_offer"`, without a prompt, and both sides SHALL show an invalid-offer error.

#### Scenario: Offer with too many files
- **WHEN** an offer that lists 10001 files arrives
- **THEN** the receiver sends `file_reject` with `code: "invalid_offer"`, opens no prompt, and both sides show an invalid-offer error

#### Scenario: Inconsistent total
- **WHEN** an offer's `totalBytes` differs from the sum of its file sizes
- **THEN** the receiver rejects it with `code: "invalid_offer"`

### Requirement: Sender respects the offer limits
The sender SHALL NOT send an offer outside the offer limits. When the user selects more than 10000 files, the sender SHALL send nothing and show a too-many-files error.

#### Scenario: Very large selection
- **WHEN** the user drops 10001 files
- **THEN** no offer is sent and the sender shows a too-many-files error
