# Tasks

## 1. Share and notice

- [x] 1.1 Update the copy and link strings in `i18n/translations.ts`. Verify with `npx tsc -b`.
- [x] 1.2 In `PeerIdentityCard.tsx`, use `navigator.share` only when the primary pointer is coarse, and show the feedback as a bubble for 1.5 s. Verify in the browser as a computer and as a phone, both with a share menu, that the right path runs, the notice disappears and the buttons do not move.

## 2. Integration checks

- [x] 2.1 Run `npx tsc -b`, `npm run lint`, `npx vitest run` and `docker compose build`; all pass.
