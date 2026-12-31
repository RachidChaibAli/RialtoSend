# Design

## Context

A symmetric NAT opens a different public port for each destination. The phone's port towards the laptop is therefore not the one that STUN reported. If the laptop sends to the right port, its own NAT opens for the phone and the connection works.

Ports seen from the phone, sorted within each round (the order in which they were assigned is unknown):

| Round | Ports |
|---|---|
| 1 | 49396, 49400, 51724, 51728, 51731 |
| 2 | 11923, 49397, 49398, 49399, 49403 |
| 3 | 11915, 11916, 11917, 11919, 11920 |
| 4 | 11914, 11918, 31284, 31285, 31293 |

The laptop got one port for all five servers in each of its 4 rounds. Neither side reported IPv6.

## Decisions

### Search both sides of each port

Port 11914 appeared in round 4, after 11915-11920 in round 3, so the next port can be below the known ones. Predicting each port from the others in its round:

| Strategy | Hits |
|---|---|
| Next 10 ports only | 13 of 20 |
| 10 ports on each side | 19 of 20 |
| 10 ports on each side, from a single random port | about 60% |

This is a small sample from one phone, and it measures ports towards STUN servers rather than towards a peer. A new connection can also land in a new group. Treat the figures as optimistic.

### Predict on the side that receives the candidates

The receiver derives the extra candidates from the ones it gets. Sending them through signaling would use the message rate limit (30/s, burst 100) and change nothing for the browser. Only the peer facing the symmetric NAT needs the new code.

### Predict only when two ports are seen

Two ports on one address are the sign of a symmetric NAT. Without this condition, the phone would also predict ports for the laptop. Each extra check opens another mapping in the carrier's NAT and pushes the real port further away.

A peer with two network interfaces behind one public IP also shows two ports. This only costs a few extra checks.

### Limit of 64

Two groups need about 40 candidates. Ports scattered over five groups would need 100 and mean that prediction is unlikely to work. The limit also bounds the connection checks that a malicious peer can cause. For each port, the nearest ones are added first.

### Parse the candidate string

The prediction copies the received candidate and changes only its port and priority. A small `PortPredictor` in `portPrediction.ts`, one per connection, remembers the ports seen and returns the new candidates, so it can be tested without WebRTC.

### Replace the STUN list

One server per operator: `stun.l.google.com:19302`, `stun.cloudflare.com:3478`, `stun.nextcloud.com:3478`, `stun.sipgate.net:3478` and `global.stun.twilio.com:3478`. All five answered from both networks. Fewer servers would expose the IP to fewer operators but reveal fewer port groups.

## Alternatives rejected

- **TURN relay:** breaks the direct-only invariant.
- **Hundreds of random ports:** too many checks for a browser, and unnecessary when ports are grouped.
- **Waiting for IPv6:** not detected on either network.

## Risks

- **It may still miss.** The user sees the same error as today and can retry.
- **Both peers behind a symmetric NAT:** both ports must be guessed at once, so it will rarely work.
- **Slower failure:** more candidates can delay the `failed` state by some seconds. Measure it in the manual test.
- **Browser limits:** a browser may cap the number of candidate pairs. The lower priority keeps the received candidates first. Check Chrome and Firefox in the manual test.
