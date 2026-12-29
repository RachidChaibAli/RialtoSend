# Design

## Context

`PeerIdentityCard` calls `navigator.share` whenever it exists, and desktop Chrome, Edge and Safari have it. The confirmation is inline text, so it shifts the buttons.

## Goals / Non-Goals

**Goals:** no share menu on computers; a short notice that does not shift the layout.

**Non-Goals:** a general toast system.

## Decisions

**Detect touch devices with `matchMedia('(pointer: coarse)')`.** It describes the primary input, so a laptop with a touch screen still counts as a computer. Alternatives: the user agent string (unreliable, iPads report as Macs) and `navigator.userAgentData.mobile` (Chromium only).

**Position the existing live region as a bubble under the buttons.** It stays mounted, so it is still announced, and it is out of the flow, so nothing moves. It shows for 1.5 s.

## Risks / Trade-offs

- [A tablet with a mouse or trackpad may report a fine pointer] → The link is copied instead, which still works.
