# System Architecture

## 1. Overview
The RialtoSend application enables direct browser-to-browser file transfers using WebRTC Data Channels. To establish a peer-to-peer connection between two browsers behind NATs/firewalls, a lightweight signaling and presence server is required.

This document details the architectural design, communication boundaries, and lifecycle of a peer session.

---

## 2. High-Level Architecture

```
                     ┌────────────────────────┐
                     │     FastAPI Backend    │
                     │ (Presence & Signaling) │
                     │       WebSockets       │
                     └───────▲────────▲───────┘
                             │        │
             WS Registration │        │ WS Registration
             & Signaling     │        │ & Signaling
                             │        │
                     ┌───────▼─┐    ┌─▼───────┐
                     │ Client A│    │ Client B│
                     │ (Peer 1)│    │ (Peer 2)│
                     └─────────┘    └─────────┘
                          ▲              ▲
                          │              │
                          └──────────────┘
                         WebRTC DataChannel
                         (Direct P2P Transfer)
```

### Components
1. **Frontend (Browser Client):**
   - Connects to the backend via WebSocket upon loading.
   - Displays assigned human-readable alias (e.g., `Red Strawberry#022331`).
   - Handles pairing user interaction (send request, accept/reject modal).
   - Establishes `RTCPeerConnection` and opens `RTCDataChannel`.
   - Transfers files chunk-by-chunk directly peer-to-peer (zero file data hits the backend).

2. **Backend (FastAPI + WebSockets):**
   - **Presence Management:** Tracks connected clients in-memory with automatic cleanup on disconnection.
   - **Pairing Coordinator:** Validates and routes connection requests and acceptance/rejection between peers.
   - **Signaling Relay:** Transparently forwards WebRTC session descriptions (SDP offers/answers) and ICE candidates between paired peers.
   - **Zero File Handling:** Does not store, proxy, or inspect file payloads, keeping memory and CPU footprint near zero.

---

## 3. Client Lifecycle & State Machine

Each connected peer transitions through the following states in the backend:

```mermaid
flowchart TD
    Start([WebSocket Connect]) --> Idle["idle<br>(Assigned Alias)"]
    
    Idle -->|Send 'request_pair'| Outgoing["outgoing_request<br>(Waiting for target)"]
    Idle -->|Receive 'incoming_request'| Incoming["incoming_request<br>(Decision modal)"]
    
    Outgoing -->|Target rejects / requester cancels / 60 s timeout| Idle
    Incoming -->|Reject / requester leaves / 60 s timeout| Idle
    
    Outgoing -->|Target Accepts| Paired["paired<br>(Signaling Active)"]
    Incoming -->|Accept| Paired
    
    Paired -->|Peer Leaves / Unpairs| Idle
    
    Idle -->|Tab Closed| Disconnected([Disconnected])
    Outgoing -->|Tab Closed| Disconnected
    Incoming -->|Tab Closed| Disconnected
    Paired -->|Tab Closed| Disconnected
    Paired -->|Connection lost| Held["paired, held<br>(Waiting for the client)"]
    Held -->|resume_pair within 60 s| Paired
    Held -->|60 s timeout / partner leaves| Disconnected
```

### State Descriptions:
- **`idle`**: The client is online, waiting to pair or receive a request.
- **`outgoing_request`**: The client has sent a pairing request to another peer and is waiting for their decision. The request expires after 60 seconds without an answer.
- **`incoming_request`**: The client has an incoming request and must accept or reject.
- **`paired`**: The two peers are mutually associated and can exchange WebRTC signaling messages (`offer`, `answer`, `ice-candidate`). If one of them loses its connection, the server holds the pair for 60 seconds so that it can return.

---

### Alias recovery
An alias stays reserved in memory for as long as a connection holds it and for one hour after that connection closes. It can be recovered for at most 12 hours from when it was assigned: an alias is temporary and belongs to nobody. When a suspended or reloaded tab reconnects, it presents its token and gets the same alias back. Its pairing is recovered only with a pair token, as described below.

```mermaid
sequenceDiagram
    participant A as Client A
    participant S as FastAPI Backend (WS)
    A->>S: Connect WebSocket
    S-->>A: welcome { displayName: temporary alias, aliasToken }
    A->>S: resume_alias { token: stored token }
    Note over S: Closes an older connection that holds the alias (4001)
    S-->>A: welcome { displayName: recovered alias, aliasToken: same token }
```

### Pair recovery
File bytes do not pass through the server, so losing the WebSocket does not have to stop a transfer. The client keeps its direct connection and returns to the pair with the token it received in `pair_accepted`. The token is kept only in memory: a reloaded page has lost its direct connection and cannot return.

```mermaid
sequenceDiagram
    participant A as Client A
    participant S as FastAPI Backend (WS)
    participant B as Client B
    Note over A,B: The direct connection and its transfers continue
    A--xS: Connection lost
    Note over S: Holds the pair for 60 s
    A->>S: Connect WebSocket
    S-->>A: welcome { displayName: temporary alias }
    A->>S: resume_pair { token: pair token }
    S-->>A: welcome { displayName: previous alias }
    S-->>A: pair_resumed { peerId: B }
    S-->>B: pair_resumed { peerId: new session of A }
```

### Direct connection recovery
When an established direct connection is lost, the clients keep the pair and build a new connection. A connection that was never established still ends the pair.

- **Loss:** the connection stays `disconnected` for 6 seconds, becomes `failed`, or one of its channels closes. `pair_resumed` during those 6 seconds also counts.
- **Attempts:** the initiator sends an offer at once, and again every 10 seconds, when an attempt fails, or when `pair_resumed` arrives. It sends nothing while its own socket is down. The other client closes its connection and waits for an offer.
- **Dead socket:** a client that gets neither a signal nor `pair_resumed` in the first 10 seconds replaces its socket and resumes the pair on the new one, once per recovery.
- **Limit:** after 60 seconds without a connection, the client leaves the pair.

Transfers pause meanwhile. When both channels of the new connection are open, each sender settles its offer with the receiver:

```mermaid
sequenceDiagram
    participant S as Sender
    participant R as Receiver
    Note over S,R: New connection open
    S->>R: transfer_resume { offerId }
    loop Every 3 s while a file is being stored
        R-->>S: transfer_resume_wait { offerId }
    end
    R-->>S: transfer_resume_ok { offerId, fileIndex, offset, agreedChunkSize }
    S->>R: chunks from that position, or only file_complete
```

An offer without an answer is sent again. A receiver that stopped the offer, or does not know it, answers `transfer_cancel`. A side that gets no answer or request in 10 seconds fails the offer.

---

## 4. WebRTC Connection Establishment Flow

```mermaid
sequenceDiagram
    autonumber
    actor Alice as Client A
    participant S as FastAPI Backend (WS)
    actor Bob as Client B

    Note over Alice,Bob: 1. Connection & Presence
    Alice->>S: Connect WebSocket
    S-->>Alice: welcome { "sessionId": "c3d4e5f6-7a8b-4c0d-9e1f-2a3b4c5d6e7f", "displayName": "Red Strawberry#022331" }
    Bob->>S: Connect WebSocket
    S-->>Bob: welcome { "sessionId": "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d", "displayName": "Blue Mango#774105" }

    Note over Alice,Bob: 2. Pairing Negotiation
    Alice->>S: request_pair { "target": "Blue Mango#774105" }
    S-->>Bob: incoming_request { "fromSessionId": "c3d4e5f6-7a8b-4c0d-9e1f-2a3b4c5d6e7f", "fromDisplayName": "Red Strawberry#022331" }
    Bob->>S: accept_pair { "fromSessionId": "c3d4e5f6-7a8b-4c0d-9e1f-2a3b4c5d6e7f" }
    S-->>Alice: pair_accepted { "peerId": "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d", "peerDisplayName": "Blue Mango#774105", "initiator": true }
    S-->>Bob: pair_accepted { "peerId": "c3d4e5f6-7a8b-4c0d-9e1f-2a3b4c5d6e7f", "peerDisplayName": "Red Strawberry#022331", "initiator": false }

    Note over Alice,Bob: 3. WebRTC Signaling (Relayed by Backend)
    Alice->>S: signal { "signalType": "offer", "payload": "SDP_OFFER" }
    S-->>Bob: signal { "signalType": "offer", "payload": "SDP_OFFER" }
    Bob->>S: signal { "signalType": "answer", "payload": "SDP_ANSWER" }
    S-->>Alice: signal { "signalType": "answer", "payload": "SDP_ANSWER" }
    Alice->>S: signal { "signalType": "ice-candidate", "payload": "ICE_CANDIDATE" }
    S-->>Bob: signal { "signalType": "ice-candidate", "payload": "ICE_CANDIDATE" }

    Note over Alice,Bob: 4. Direct P2P File Transfer
    Alice<<-->>Bob: Direct WebRTC DataChannel (Encrypted, Peer-to-Peer)
```

---

## 5. Security & Privacy Considerations
1. **No Data Retention:** File payloads never reach the server.
2. **End-to-End Encryption:** WebRTC Data Channels enforce DTLS (Datagram Transport Layer Security) encryption out of the box.
3. **Explicit Consent:** A connection is never established automatically; target peers must explicitly click "Accept" before any signaling or data transfer starts.
4. **Instant Teardown:** Leaving or closing the tab immediately unpairs the peer and notifies the partner. A lost connection holds the pair for at most 60 seconds, which prevents stale sessions. An unpaired connection without activity is closed after one hour.
5. **Alias Ownership:** Knowing an alias is not enough to take it: recovering it needs the random token that only its owner received. The same applies to returning to a pair.

