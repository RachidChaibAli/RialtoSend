# Proposal

## Why

On a computer the system share menu gets in the way: the user only wants the link on the clipboard. The menu is useful on phones and tablets.

## What Changes

- On a computer, Share copies the link and never opens a share menu. Phones and tablets keep the menu.
- Copy and Share confirm in a small notice for about a second and a half: "Name copied to clipboard" or "Link copied to clipboard". The notice does not move the buttons.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `ui-shell`: the share menu is limited to touch devices, and the copy notices are specified.

## Impact

- `frontend/src/components/connection/PeerIdentityCard.tsx`, `frontend/src/i18n/translations.ts`.
