"""Remembers which aliases are reserved and the token that recovers each one."""

import secrets
import time
from collections.abc import Callable
from dataclasses import dataclass

from backend import limits


@dataclass
class _Entry:
    alias: str
    # Fixed when the alias is assigned: nobody keeps an alias for good
    max_expiry: float
    # Set while the owner is away
    away_expiry: float | None = None

    def is_expired(self, now: float) -> bool:
        return now >= self.max_expiry or (self.away_expiry is not None and now >= self.away_expiry)


class AliasRegistry:
    """Keeps an alias for a while after its owner disconnects, up to a maximum age since it was assigned."""

    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        # Tokens of open connections
        self._held: dict[str, _Entry] = {}
        # Tokens of absent owners, in the order they left
        self._away: dict[str, _Entry] = {}
        # Lowercased alias -> token
        self._token_by_alias: dict[str, str] = {}

    def issue(self, alias: str) -> str:
        """Reserves the alias for a new connection and returns its token. At the limit, the oldest is forgotten."""
        self._drop_expired()
        while len(self._held) + len(self._away) >= limits.MAX_ALIAS_TOKENS:
            self._drop(next(iter(self._away or self._held)))
        token = secrets.token_urlsafe(32)
        self._held[token] = _Entry(alias, self._clock() + limits.ALIAS_MAX_AGE_S)
        self._token_by_alias[alias.lower()] = token
        return token

    def recover(self, token: str) -> str | None:
        """Returns the token's alias, or None if the token is unknown or expired."""
        entry = self._held.get(token) or self._away.get(token)
        return entry.alias if entry and not entry.is_expired(self._clock()) else None

    def hold(self, token: str) -> None:
        """Marks the token's owner as connected again."""
        entry = self._away.pop(token, None)
        if entry:
            entry.away_expiry = None
            self._held[token] = entry

    def release(self, token: str) -> None:
        """Marks the token's owner as away: the alias is kept for a limited time from now."""
        entry = self._held.pop(token, None)
        if entry:
            entry.away_expiry = self._clock() + limits.ALIAS_AWAY_TTL_S
            self._away[token] = entry

    def is_reserved(self, alias: str) -> bool:
        token = self._token_by_alias.get(alias.lower())
        return token is not None and self.recover(token) is not None

    def forget(self, alias: str) -> None:
        token = self._token_by_alias.get(alias.lower())
        if token:
            self._drop(token)

    def clear(self) -> None:
        self._held.clear()
        self._away.clear()
        self._token_by_alias.clear()

    def _drop_expired(self) -> None:
        # An entry that reaches its maximum age behind a live one waits here for at most the away time
        now = self._clock()
        while self._away:
            token, entry = next(iter(self._away.items()))
            if not entry.is_expired(now):
                return
            self._drop(token)

    def _drop(self, token: str) -> None:
        entry = self._held.pop(token, None) or self._away.pop(token)
        # The alias may have been assigned again, with another token, since this one expired
        if self._token_by_alias.get(entry.alias.lower()) == token:
            del self._token_by_alias[entry.alias.lower()]
