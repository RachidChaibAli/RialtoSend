# Spec Delta

## ADDED Requirements

### Requirement: Share a pairing link
While the user has an alias, the identity card SHALL offer a share action next to the copy action. It SHALL share a link to the site that carries the alias, in the form `https://<host>/Adjective-Noun#NNNNNN`, through the device's share menu, or copy the link to the clipboard where no share menu is available. The outcome of a clipboard copy and any failure SHALL be shown and announced.

#### Scenario: Share menu available
- **WHEN** a user with the alias `Red Strawberry#022331` presses Share on a device with a share menu
- **THEN** the share menu opens with the link `https://<host>/Red-Strawberry#022331`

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
