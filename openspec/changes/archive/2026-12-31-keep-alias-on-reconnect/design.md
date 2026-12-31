# Design

## Context

- `main.py` creates the session and sends `welcome` as soon as the socket opens. `handle_disconnect` removes the session at once.
- The client drops its alias on `disconnected` and retries with a delay of up to 30 s. A phone can freeze that timer while the tab is hidden.
- uvicorn already pings every 20 s and drops a socket after 20 s without an answer (its defaults). Browsers answer pings on their own, so an open tab that does nothing stays connected indefinitely.
- Existing limits: 2000 sessions in total, 10 sockets and 30 handshakes per minute per IP.

## Goals / Non-Goals

**Goals:** keep the alias for a suspended or reloaded tab, with a small, bounded table and without a secret to manage.

**Non-Goals:** keeping a pairing or transfer after a drop, holding requests for an absent peer, keeping aliases across deployments, permanent identities.

## Decisions

### Reservation table with random tokens

The server keeps a table in memory from each token (256 random bits) to its alias and expiry, and an index of the reserved aliases. Alias generation draws again if the alias is in that index or held by an open connection. An absent client has no session: it does not count towards the session cap and cannot receive requests.

The entries of connected and absent clients are kept apart. Absent ones are in the order they left, so expired ones are removed from the front whenever an alias is assigned, without a timer. An entry that reaches its maximum age behind a live one is already refused, and is removed at most one hour later. At the limit, absent clients are forgotten first. When a client recovers an alias, the entry of its unused temporary alias is removed.

A signed token would need no table, but it could not reserve the alias: another client might be given it while its owner is away. With the table, a signature adds nothing. Accepting an alias without proof would let anyone who sees a link take it.

The limit of 100,000 entries stops connections opened in bulk from exhausting memory. One IP can create about 1,800 entries per hour through the existing handshake limit.

### One hour away, 12 hours at most

The hour starts when the client disconnects, not when the alias is assigned. With a fixed hour from the assignment, a visible tab that waited for a peer was closed as idle at the same moment its token expired: it silently got a new alias and the shared link stopped working. A long transfer that dropped also came back with another alias.

Returning restarts the hour, so a maximum age is needed: 12 hours from the assignment, which recovering does not extend. It covers a working day, and the next day brings a new alias. 24 hours would let the same alias appear on two consecutive days and suggest that it belongs to the user. The maximum also bounds the use of a stolen token.

Changing the alias of an open connection at the maximum was rejected: it would break a link that still works. The change happens on its next reconnection.

### Recover with a message

With a stored token, the client sends `resume_alias {token}` in `onopen`, before any other message, and ignores the first `welcome`. The server always answers a first `resume_alias` from an idle session with a second `welcome`, so the user never sees a temporary alias. Clients without a token work as before.

A query parameter would put the token in the nginx access log. The client's debug log prints whole messages, so it must redact `token` and `aliasToken`. Pydantic errors are already logged without input.

### Replacing the old connection

The server unregisters the old session before it renames the new one, and closes the old socket in the background. The order matters: `unregister` removes the alias from the lookup table, so a later cleanup of the old session must find nothing to remove.

### One tab per alias

The token is kept in `sessionStorage`: it survives a reload and is separate for each tab, but duplicating a tab copies it. Each tab therefore holds a Web Lock named after its alias. On page load, a client that cannot get the lock within 500 ms discards the token. The short wait covers a reload in which the old page has not released the lock yet.

If storage or Web Locks are unavailable, the client logs a warning. Without storage the alias is kept only until the page is reloaded; without locks, a duplicated tab takes the alias from the original, which gets a new one through 4001.

### Idle and deliberately idle connections

| Connection | Handling |
|---|---|
| Dead (no network, suspended phone) | Dropped by the existing ping within about 40 s |
| Does not read its messages | Dropped at 256 unread messages, or by the ping |
| Open but unused | Closed with 4002 after one hour (new) |
| Opened in bulk to use up places | Per-IP limits and the session cap; one hour at most per socket |
| Paired and silent | Kept: the server cannot tell it from a direct transfer |

A `call_later` timer per session checks the time of its last activity. It closes the session if it is `idle` and expired, and otherwise schedules itself again. Activity is any client message or any pairing change, including one caused by the peer.

The idle close cleans up forgotten tabs; it does not stop an attacker, who can reconnect. That needs the per-IP limits, and a distributed attack needs the layer 7 protection already in the backlog.

## Risks / Trade-offs

- [A stolen token lets someone use the alias and evict its owner] → It requires running code in the page or access to the browser. The CSP, the 12-hour maximum and the notice shown on 4001 limit it. The recipient must still accept every pairing.
- [A hidden desktop tab waiting for a peer becomes unreachable after one hour] → Accepted; it recovers when the user returns, with the same alias if that is within the next hour.
- [A tab older than 12 hours gets a new alias on its next reconnection, without a notice] → Accepted: aliases are temporary.
- [The browser believes a dead socket is open after waking up] → Not covered: the client notices when the browser reports the close. Measure it in the manual test.
- [A peer opens the link while the owner is still in the other app] → Still "unavailable"; they must retry.
- [Aliases change on each deployment, because the table is in memory] → Accepted.
- [Many IPs fill the table and push out absent clients] → They get a new alias, as today. Open connections are not affected.

## Migration Plan

Deploy backend and frontend together as usual. Pages already open ignore `aliasToken` and keep working. A rollback needs no data change: a new page connected to an old backend gets no second `welcome` and shows no alias until its tab is closed and reopened.
