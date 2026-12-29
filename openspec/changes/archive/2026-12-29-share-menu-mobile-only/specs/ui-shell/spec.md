# Spec Delta

## MODIFIED Requirements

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

## ADDED Requirements

### Requirement: Brief copy notice
After a copy or share action, the identity card SHALL show a notice that names what was copied, the name or the link, or says that it failed. The notice SHALL disappear by itself after one to two seconds and SHALL NOT move the buttons.

#### Scenario: Name copied
- **WHEN** the user presses Copy
- **THEN** a notice says that the name was copied to the clipboard and disappears within two seconds

#### Scenario: Link copied
- **WHEN** Share copies the link
- **THEN** a notice says that the link was copied to the clipboard and disappears within two seconds
