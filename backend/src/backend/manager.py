import asyncio
import secrets
import time
from dataclasses import dataclass, field
from typing import Any

from fastapi import WebSocket

from backend import limits
from backend.alias_registry import AliasRegistry
from backend.limits import TokenBucket
from backend.schemas import ClientState


@dataclass(frozen=True)
class CloseRequest:
    """Queued after a session's last messages: the writer closes the socket once they are sent."""

    code: int


OutboundItem = dict[str, Any] | CloseRequest


def _message_bucket() -> TokenBucket:
    return TokenBucket(limits.MESSAGE_RATE_PER_S, limits.MESSAGE_BURST)


def _invalid_bucket() -> TokenBucket:
    return TokenBucket(limits.INVALID_RATE_PER_S, limits.INVALID_BURST)


def _pair_request_bucket() -> TokenBucket:
    return TokenBucket(limits.PAIR_REQUEST_RATE_PER_S, limits.PAIR_REQUEST_BURST)


def _outbox() -> "asyncio.Queue[OutboundItem]":
    return asyncio.Queue(maxsize=limits.OUTBOUND_QUEUE_MAX)


@dataclass
class ClientSession:
    session_id: str
    display_name: str
    # Recovers display_name on a later connection; empty only in tests that never send a welcome
    alias_token: str = field(default="", repr=False, kw_only=True)
    websocket: WebSocket
    state: ClientState = ClientState.IDLE
    pending_peer_id: str | None = None
    paired_peer_id: str | None = None
    # Returns this client to its pair on a later connection; set while paired
    pair_token: str | None = field(default=None, repr=False)
    # Set while the pair waits for this client to reconnect
    hold_timer: asyncio.TimerHandle | None = None
    # Messages waiting to be written by `writer_task`, so a client that does not read never blocks a sender
    outbox: "asyncio.Queue[OutboundItem]" = field(default_factory=_outbox)
    writer_task: "asyncio.Task[None] | None" = None
    # Shared with the other party of a pending request; expires the request
    pair_timer: asyncio.TimerHandle | None = None
    # Set once the server has decided to end the session; later messages are ignored
    closed: bool = False
    # A connection may present an alias token only once
    alias_resume_used: bool = False
    # A connection may present a pair token only once
    pair_resume_used: bool = False
    # Last client message or pairing change
    last_activity: float = field(default_factory=time.monotonic)
    idle_timer: asyncio.TimerHandle | None = None
    message_bucket: TokenBucket = field(default_factory=_message_bucket)
    invalid_bucket: TokenBucket = field(default_factory=_invalid_bucket)
    pair_request_bucket: TokenBucket = field(default_factory=_pair_request_bucket)

    def touch(self) -> None:
        self.last_activity = time.monotonic()

    def cancel_idle_timer(self) -> None:
        if self.idle_timer:
            self.idle_timer.cancel()
            self.idle_timer = None

    def cancel_pair_timer(self) -> None:
        if self.pair_timer:
            self.pair_timer.cancel()
            self.pair_timer = None

    @property
    def is_held(self) -> bool:
        """True while the client is away and its pair waits for it."""
        return self.hold_timer is not None

    def stop(self) -> None:
        """Stops the timers and the writer: this session's connection is no longer used."""
        self.closed = True
        self.cancel_pair_timer()
        self.cancel_idle_timer()
        if self.hold_timer:
            self.hold_timer.cancel()
            self.hold_timer = None
        if self.writer_task:
            self.writer_task.cancel()

    def reset(self) -> None:
        """Reset session to idle state without any pending or active peer."""
        self.cancel_pair_timer()
        self.touch()
        self.state = ClientState.IDLE
        self.pending_peer_id = None
        self.paired_peer_id = None
        self.pair_token = None

    def set_paired(self, peer_id: str) -> str:
        """Transition session to paired state with given peer. Returns the token that resumes the pair."""
        self.cancel_pair_timer()
        self.state = ClientState.PAIRED
        self.paired_peer_id = peer_id
        self.pending_peer_id = None
        self.pair_token = secrets.token_urlsafe(32)
        return self.pair_token

    def set_pending(self, state: ClientState, peer_id: str) -> None:
        """Set a pending pairing state (incoming or outgoing)."""
        self.state = state
        self.pending_peer_id = peer_id


class ConnectionManager:
    def __init__(self) -> None:
        # Maps session_id -> ClientSession
        self.sessions: dict[str, ClientSession] = {}
        # Maps lowercased display_name -> session_id for fast lookup
        self.display_name_to_id: dict[str, str] = {}
        self.aliases = AliasRegistry()

    def register(self, session: ClientSession) -> None:
        self.sessions[session.session_id] = session
        self.display_name_to_id[session.display_name.lower()] = session.session_id

    def unregister(self, session_id: str) -> ClientSession | None:
        session = self.sessions.pop(session_id, None)
        if session:
            self.display_name_to_id.pop(session.display_name.lower(), None)
        return session

    def rename(self, session: ClientSession, display_name: str) -> None:
        self.display_name_to_id.pop(session.display_name.lower(), None)
        session.display_name = display_name
        self.display_name_to_id[display_name.lower()] = session.session_id

    def is_alias_taken(self, display_name: str) -> bool:
        """True while a connection holds the alias or its token is still valid."""
        return self.find_peer(display_name) is not None or self.aliases.is_reserved(display_name)

    def get_by_id(self, session_id: str) -> ClientSession | None:
        return self.sessions.get(session_id)

    def find_by_pair_token(self, token: str) -> ClientSession | None:
        return next((s for s in self.sessions.values() if s.pair_token == token), None)

    def find_peer(self, target: str) -> ClientSession | None:
        """Find a peer session by session_id or case-insensitive display_name."""
        clean_target = target.strip()
        if clean_target in self.sessions:
            return self.sessions[clean_target]
        sid = self.display_name_to_id.get(clean_target.lower())
        return self.sessions.get(sid) if sid else None
