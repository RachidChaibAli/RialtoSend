"""Abuse limits for the signaling server. Per-IP limits live in nginx (frontend/nginx)."""

import time
from collections.abc import Callable

# Concurrent sessions the single backend process accepts; more are closed with 1013.
MAX_SESSIONS = 2000

# Every message a connection sends: sustained rate (per second) and burst.
MESSAGE_RATE_PER_S = 30.0
MESSAGE_BURST = 100

# Invalid messages (non-JSON or schema errors) before the connection is closed.
INVALID_RATE_PER_S = 1.0
INVALID_BURST = 10

# request_pair messages: 5 per minute, so aliases cannot be scanned.
PAIR_REQUEST_RATE_PER_S = 5 / 60
PAIR_REQUEST_BURST = 5

# A pending pairing request expires after this many seconds.
PAIR_REQUEST_TIMEOUT_S = 60.0

# Messages waiting to be written to one client before it counts as not reading.
OUTBOUND_QUEUE_MAX = 256

# WebSocket close codes (RFC 6455).
CLOSE_POLICY_VIOLATION = 1008
CLOSE_MESSAGE_TOO_BIG = 1009
CLOSE_TRY_AGAIN_LATER = 1013


class TokenBucket:
    """Allows `burst` events at once and `rate` events per second after that."""

    def __init__(self, rate: float, burst: int, clock: Callable[[], float] = time.monotonic) -> None:
        self._rate = rate
        self._burst = float(burst)
        self._clock = clock
        self._tokens = float(burst)
        self._last = clock()

    def try_take(self) -> bool:
        now = self._clock()
        self._tokens = min(self._burst, self._tokens + (now - self._last) * self._rate)
        self._last = now
        if self._tokens >= 1:
            self._tokens -= 1
            return True
        return False
