# ui-shell Specification

## Purpose
Present identity, pairing and transfers to the user.

## Requirements

### Requirement: Two languages
The interface SHALL be available in Spanish and English, detect the browser language, offer a language selector and remember the user's choice. The document `lang` SHALL follow the active language. Errors SHALL be stored as codes and translated when shown, so they follow language changes.

#### Scenario: Language changed
- **WHEN** the user switches language and reloads
- **THEN** the chosen language is kept

### Requirement: Prompts for incoming actions
Incoming pairing requests and file offers SHALL require an explicit accept or decline.

#### Scenario: File offer
- **WHEN** an offer arrives
- **THEN** a prompt shows the sender's alias, file names, total size and whether files are stored on disk or in memory, and, where the destination can be chosen, whether it will be asked for as a file, a folder or one destination per file

#### Scenario: Large file buffered in memory
- **WHEN** an offer contains a file larger than 1 GiB and OPFS is unavailable, so it will be buffered in memory
- **THEN** the prompt warns, naming each such file and its size, that the tab may run out of memory, and still allows accepting

#### Scenario: Large file streamed to disk
- **WHEN** an offer contains files larger than 1 GiB and OPFS is available
- **THEN** no memory warning is shown

#### Scenario: Disk space needed
- **WHEN** an offer arrives
- **THEN** the prompt shows the free disk space needed next to the total size, in plain words, and does not block accepting

#### Scenario: Choosing per-file destinations
- **WHEN** an offer with two or more files arrives and the destination can be chosen
- **THEN** the prompt offers a folder by default and an option to choose each file's destination, and with that option each file shows its chosen destination or a button to choose it

#### Scenario: Requester cancels
- **WHEN** the requester cancels or disconnects while the pairing prompt is open
- **THEN** the prompt closes and the user sees that the request was cancelled

### Requirement: Accessible prompts and progress
Prompts SHALL be native modal dialogs (focus contained, Esc declines). Every input SHALL have a visible label, icon-only buttons SHALL have an accessible name, progress SHALL use `<progress>`, and finished transfers and errors SHALL be announced through live regions.

#### Scenario: Keyboard user receives a pairing request
- **WHEN** a pairing request arrives
- **THEN** focus moves into the dialog and Esc declines it

### Requirement: Honest connection status
The header SHALL show a direct connection as active only when the WebRTC connection is `connected`; while paired but not yet connected for the first time it SHALL show a connecting state, and while an established connection is interrupted it SHALL show a reconnecting state. A pending outgoing request SHALL be cancellable.

#### Scenario: Paired, ICE still negotiating
- **WHEN** the pair is accepted but WebRTC is not yet connected
- **THEN** the header shows "connecting" and sending files is disabled

#### Scenario: Established connection interrupted
- **WHEN** a pair that was connected loses its direct connection
- **THEN** the header shows "reconnecting", not "connecting", and sending files is disabled

### Requirement: Saving state on the receiver
While a received file is being copied from private storage to its destination, the receiver's transfer list SHALL show it as saving, distinct from transferring and completed. It SHALL show as completed once the copy succeeds or the download is triggered, and show the error if the export fails.

#### Scenario: Copy in progress
- **WHEN** every byte of a file has arrived and the copy to the chosen destination is running
- **THEN** the receiver's list shows the file as saving

#### Scenario: Copy fails
- **WHEN** the copy to the destination fails and the file is offered as a download instead
- **THEN** the receiver's list shows the export error for that file

### Requirement: Queued state after accepting
Once an offer is accepted, files that wait for earlier files of the same batch SHALL show as queued on both sides, not as waiting for approval.

#### Scenario: Batch in progress
- **WHEN** the first file of an accepted batch is transferring
- **THEN** the later files show as queued ("En cola") and can still be cancelled

### Requirement: Share a pairing link
While the user has an alias, the identity card SHALL offer a share action next to the copy action. It SHALL share a link to the site that carries the alias, in the form `https://<host>/Adjective-Noun#NNNNNN`. On devices whose main input is touch it SHALL use the device's share menu; on any other device, or where no share menu is available, it SHALL copy the link to the clipboard. The outcome of a clipboard copy and any failure SHALL be shown and announced.

#### Scenario: Share menu available
- **WHEN** a user with the alias `Red Strawberry#022331` presses Share on a phone or tablet with a share menu
- **THEN** the share menu opens with the link `https://<host>/Red-Strawberry#022331`

#### Scenario: Computer
- **WHEN** the user presses Share on a computer, even if its browser has a share menu
- **THEN** no menu opens, the link is copied to the clipboard and the card says that the link was copied

#### Scenario: No share menu
- **WHEN** the user presses Share in a browser without a share menu
- **THEN** the link is copied to the clipboard and the card says that the link was copied

#### Scenario: User closes the share menu
- **WHEN** the user dismisses the share menu without sharing
- **THEN** no error is shown

#### Scenario: Sharing fails
- **WHEN** the share menu or the clipboard copy fails for any other reason
- **THEN** the card shows that the link could not be shared

### Requirement: Prefill the alias from a pairing link
Opening a pairing link SHALL show the normal page with the link's alias filled in the field for the other device's alias, and SHALL then remove the alias from the address bar. It SHALL NOT send a pairing request until the user submits the form. A link whose path or fragment does not match the alias format SHALL leave the field empty.

#### Scenario: Valid link
- **WHEN** a user opens `https://<host>/Red-Strawberry#022331`
- **THEN** the field contains `Red Strawberry#022331`, the address bar shows `https://<host>/`, and no pairing request has been sent

#### Scenario: Link with a space
- **WHEN** a user opens `https://<host>/Red Strawberry#022331`
- **THEN** the field contains `Red Strawberry#022331`

#### Scenario: Malformed link
- **WHEN** a user opens a link without the six digits, or with any other path
- **THEN** the normal page is shown with the field empty

#### Scenario: Alias no longer in use
- **WHEN** the user submits a prefilled alias whose owner has disconnected or reconnected under a new alias
- **THEN** the usual "peer unavailable" error is shown and the field can be edited

### Requirement: Brief copy notice
After a copy or share action, the identity card SHALL show a notice that names what was copied, the name or the link, or says that it failed. The notice SHALL disappear by itself after one to two seconds and SHALL NOT move the buttons.

#### Scenario: Name copied
- **WHEN** the user presses Copy
- **THEN** a notice says that the name was copied to the clipboard and disappears within two seconds

#### Scenario: Link copied
- **WHEN** Share copies the link
- **THEN** a notice says that the link was copied to the clipboard and disappears within two seconds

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
