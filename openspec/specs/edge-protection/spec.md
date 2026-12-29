# edge-protection Specification

## Purpose

Define what the public HTTPS edge enforces before any request reaches the signaling server, so that a single client, a hostile website or a slow connection cannot exhaust it.

## Requirements

### Requirement: Same-origin WebSocket handshake
The edge SHALL accept a WebSocket handshake on `/ws` only when its `Origin` header equals the site's own HTTPS origin. Any other or missing `Origin` SHALL be refused with HTTP 403, and the request SHALL NOT reach the signaling server.

#### Scenario: Handshake from the app
- **WHEN** the app served from `https://rialtosend.com` opens `/ws`
- **THEN** the handshake succeeds

#### Scenario: Handshake from another website
- **WHEN** a page on another origin opens a WebSocket to `/ws`
- **THEN** the edge answers 403 and the signaling server sees no connection

#### Scenario: Handshake without Origin
- **WHEN** a client opens `/ws` without an `Origin` header
- **THEN** the edge answers 403

### Requirement: Per-IP WebSocket limits
The edge SHALL limit each client IP to 10 concurrent `/ws` connections and to 30 new `/ws` handshakes per minute, with a burst of 20. A handshake over either limit SHALL be refused with HTTP 429.

#### Scenario: Too many sockets from one IP
- **WHEN** one IP already holds 10 open `/ws` connections and opens another
- **THEN** the new handshake gets 429 and the existing connections stay open

#### Scenario: Reconnection storm
- **WHEN** one IP opens more handshakes than the rate and burst allow
- **THEN** the extra handshakes get 429

### Requirement: Per-IP request rate limit
The edge SHALL limit every other request to 20 per second per client IP, with a burst of 50, and `/health` to 1 per second with a burst of 5. A request over the limit SHALL be refused with HTTP 429.

#### Scenario: Normal page load
- **WHEN** a browser loads the app and its assets
- **THEN** no request is refused

#### Scenario: Health endpoint flood
- **WHEN** one IP requests `/health` more than the rate and burst allow
- **THEN** the extra requests get 429

### Requirement: Slow client timeouts
The edge SHALL close a connection that takes more than 10 seconds to send its request headers or between two reads of a request body, and SHALL refuse request bodies over 16 KiB.

#### Scenario: Slow headers
- **WHEN** a client sends its request headers one byte at a time for longer than 10 seconds
- **THEN** the edge closes the connection

### Requirement: Strict transport security
Every HTTPS response from the edge SHALL carry a `Strict-Transport-Security` header, so that browsers never contact the site over plain HTTP after the first visit.

#### Scenario: Header on the app
- **WHEN** a browser loads any page or asset over HTTPS
- **THEN** the response includes `Strict-Transport-Security`

### Requirement: Health endpoint exposure
`/health` SHALL report only whether the service is up and SHALL NOT disclose usage figures such as the number of connected clients.

#### Scenario: Health check
- **WHEN** a client requests `/health`
- **THEN** it receives `{"status": "ok"}` and nothing else
