# Tasks

## 1. Alias link

- [x] 1.1 Add `frontend/src/utils/aliasLink.ts` with `buildAliasLink` and `parseAliasLink`, and `frontend/tests/alias.link.spec.ts` covering the round trip, the `%20` form, a missing or short tag, extra path segments and `/`. Verify with `npx vitest run tests/alias.link.spec.ts`.

## 2. Prefill

- [x] 2.1 In `ConnectForm.tsx`, initialize `target` from the link and replace the URL with `/` in a mount effect when it held a valid alias. Verify in the browser that `/Red-Strawberry#022331` fills the field, the address bar shows `/`, and no `request_pair` is sent.

## 3. Share button

- [x] 3.1 Add the Spanish and English strings to `i18n/translations.ts` (button, accessible name, link copied, sharing failed). Verify with `npx tsc -b`.
- [x] 3.2 In `PeerIdentityCard.tsx`, add the Share button next to Copy: `navigator.share` when available, otherwise the clipboard; ignore `AbortError`, log and show other failures in the existing live region. Verify in the browser with the share menu present, absent, dismissed and failing, and check the card's layout at phone width.
- [x] 3.3 Mention the link in `README.md` and in the frontend section of `CLAUDE.md`. Verify that the documented format matches `buildAliasLink`.

## 4. Integration checks

- [x] 4.1 Run `npx tsc -b`, `npm run lint` and `npx vitest run` in `frontend/`; all pass.
- [x] 4.2 Run `docker compose build` and `docker compose up -d`, share from one browser, open the link in another and pair. Verify that the page loads from the link's path through nginx and the pair forms.
