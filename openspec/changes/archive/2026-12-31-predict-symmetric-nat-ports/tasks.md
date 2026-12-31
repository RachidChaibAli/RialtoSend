# Tasks

## 1. STUN servers

- [x] 1.1 Replace `STUN_SERVERS` in `frontend/src/services/webrtc.service.ts` with the five servers in `design.md`. Extend FE-RTC-03 to check that no host is repeated and at least three are configured. Verify with `npx vitest run tests/webrtc.service.spec.ts` and the no-TURN grep.

## 2. Port prediction

- [x] 2.1 Add `frontend/src/services/portPrediction.ts` and `frontend/tests/port.prediction.spec.ts`. Cover: two ports trigger predictions, one port does not, a later port extends them, no duplicates, the 1024-65535 range, the limit of 64, lower priority, and host, TCP, IPv6 and malformed candidates being ignored. Verify with `npx vitest run tests/port.prediction.spec.ts`.
- [x] 2.2 Use it in `webrtc.service.ts` for candidates that arrive directly and for queued ones. Log rejected predictions, log at debug level how many were added, and reset the state in `close()`. Add service tests for both paths, a rejected prediction and a new pair. Verify with `npx vitest run`.

## 3. Checks and documentation

- [x] 3.1 Update `CLAUDE.md`, `docs/DEPLOYMENT.md`, `docs/AUDIT.md` (SEC15) and `frontend/README.md`.
- [x] 3.2 Run `npx tsc -b`, `npm run lint`, `npx vitest run` and `docker compose build`.

## 4. Manual test (needs the deployed version)

- [ ] 4.1 With the phone on mobile data and the laptop on fiber, try to pair 10 times and transfer one file. Record how many attempts connect, the time to connect and the time to fail. Repeat with Firefox on the laptop.
- [ ] 4.2 Check that two devices on normal networks still connect and get no predicted candidates.
