# Design

## Context

See proposal.md for motivation. Relevant current state:

- Aliases are `Adjective Noun#NNNNNN` (`backend/src/backend/names.py`), one ASCII word each. The server assigns a new one on every WebSocket connection.
- In a URL, everything from `#` on is the fragment, which browsers do not send to the server. The alias therefore splits into the path (`/Red-Strawberry`) and the fragment (`#022331`).
- nginx already serves `index.html` for unknown paths (`try_files $uri /index.html`), and Vite does the same in development. Built assets use absolute URLs, so they load from any path.
- The app has no router, and `ConnectForm` keeps the alias in local state.

## Goals / Non-Goals

**Goals:** a readable link, handled entirely in the frontend.

**Non-Goals:** pairing automatically, QR codes, aliases that survive a reconnection, a router.

## Decisions

**Path plus fragment, with a hyphen for the space.** `/Red-Strawberry#022331` keeps the alias readable. A raw space would become `%20`, and chat apps may cut the link there. The parser accepts both `-` and `%20`, so a hand-written link works. Alternative: put the whole alias in the fragment (`/#Red-Strawberry-022331`), which keeps all of it out of the server's access log. Rejected because it reads worse, and the logged part (adjective and noun) does not identify a session without the digits.

**One small module, `utils/aliasLink.ts`.** `buildAliasLink(origin, alias)` and `parseAliasLink(pathname, hash)` are pure functions, so they are tested without rendering. The parser matches a strict pattern (one word, separator, one word; `#` and six digits) and returns `null` otherwise. It does not check the word lists, which would duplicate the backend's.

**Read in the state initializer, clean the URL in an effect.** `ConnectForm` calls the parser in its `useState` initializer and a mount effect calls `history.replaceState` to `/` when the URL held a valid alias. The initializer stays pure, which matters because StrictMode runs it twice. Cleaning the URL prevents a stale alias from coming back on reload or being bookmarked. Reloading therefore empties the field.

**Prefill only.** Connecting on load would let any link trigger a pairing request, and would spend the request rate limit without a user action.

**`navigator.share` first, clipboard second.** The call passes only `url` and runs directly in the click handler, because it needs a user gesture. `AbortError` means that the user closed the menu and is ignored; other errors are logged and shown. Copy and Share use the same feedback live region.

## Risks / Trade-offs

- [The alias changes if the sharer's socket drops, and phones may suspend the tab while the user is in the chat app] → The recipient gets the existing "peer unavailable" error. Copying the alias has the same limit today; keeping the alias across reconnections is already in `docs/BACKLOG.md`.
- [A chat app might drop the fragment] → The link still opens the normal page, with the field empty.
- [Desktop browsers with a share menu open it instead of copying] → The user can still copy the alias with Copy, and system share menus usually include a copy action.
