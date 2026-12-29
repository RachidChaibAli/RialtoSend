# Proposal

## Why

To pair, one user has to send their alias through some other app, and the other has to open the site and type or paste it. A link that carries the alias removes both steps.

## What Changes

- Add a **Share** button next to **Copy** in the identity card. It shares a link such as `https://<host>/Red-Strawberry#022331` through the device's share menu, or copies it to the clipboard where there is no share menu.
- Opening that link shows the normal page with the alias already filled in the "other device's alias" field. The user still presses Connect, and the other side still accepts.
- **Copy** keeps copying the plain alias.

No backend, protocol or nginx change.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `ui-shell`: adds sharing a pairing link and prefilling the alias from it.

## Impact

- `frontend/src/components/connection/PeerIdentityCard.tsx`: Share button and its feedback.
- `frontend/src/components/connection/ConnectForm.tsx`: initial value from the link.
- `frontend/src/utils/aliasLink.ts` (new): builds and parses the link.
- `frontend/src/i18n/translations.ts`: new strings in Spanish and English.
- Tests: `frontend/tests/alias.link.spec.ts` (new).
- Docs: `README.md`, `CLAUDE.md`.
