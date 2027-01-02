import asyncio
import json
import logging
import os
import time
import uuid
from collections.abc import Coroutine
from typing import Any

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from pydantic import ValidationError

from backend import limits
from backend.manager import ClientSession, CloseRequest, ConnectionManager
from backend.names import generate_display_name
from backend.schemas import (
    MAX_MESSAGE_SIZE_BYTES,
    AcceptPairClientMessage,
    ClientState,
    ErrorCode,
    ErrorMessage,
    IncomingRequestMessage,
    LeavePairClientMessage,
    PairAcceptedMessage,
    PairRejectedMessage,
    PairResumedMessage,
    PairResumeFailedMessage,
    PeerDisconnectedMessage,
    RejectPairClientMessage,
    RequestPairClientMessage,
    ResumeAliasClientMessage,
    ResumePairClientMessage,
    SignalClientMessage,
    SignalMessage,
    WelcomeMessage,
    client_message_adapter,
)

logging.basicConfig(
    level=os.environ.get("LOG_LEVEL", "INFO").upper(),
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("rialtosend.backend")

# No CORS middleware: nginx serves the frontend and proxies /ws and /health
# from the same origin, and WebSocket handshakes are not subject to CORS.
app = FastAPI(title="RialtoSend Signaling Server", version="0.1.0")

manager = ConnectionManager()

# How long a server-initiated close waits for the queued messages to be written.
CLOSE_FLUSH_TIMEOUT_S = 5.0

# Keeps fire-and-forget tasks referenced until they finish.
_background_tasks: set[asyncio.Task[None]] = set()


def _on_background_done(task: asyncio.Task[None]) -> None:
    _background_tasks.discard(task)
    if not task.cancelled() and task.exception():
        logger.error("Background task failed", exc_info=task.exception())


def spawn(coro: Coroutine[Any, Any, None]) -> None:
    task = asyncio.create_task(coro)
    _background_tasks.add(task)
    task.add_done_callback(_on_background_done)


@app.get("/health")
async def health_check():
    # No usage figures: they would tell an attacker whether an attack works.
    return {"status": "ok"}


async def write_loop(session: ClientSession) -> None:
    """Writes the session's queued messages in order, then closes on a CloseRequest."""
    try:
        while True:
            item = await session.outbox.get()
            if isinstance(item, CloseRequest):
                await session.websocket.close(code=item.code)
                return
            await session.websocket.send_json(item)
    except (RuntimeError, OSError, WebSocketDisconnect) as err:
        logger.info("Stopped writing to session %s: %r", session.session_id, err)


async def close_quietly(ws: WebSocket, code: int) -> None:
    """Closes a socket whose client may not read; gives up after the flush timeout."""
    try:
        await asyncio.wait_for(ws.close(code=code), CLOSE_FLUSH_TIMEOUT_S)
    except (RuntimeError, OSError, TimeoutError) as err:
        logger.info("Could not close socket cleanly (code %d): %r", code, err)


async def close_session(session: ClientSession, code: int) -> None:
    """Server-initiated close: writes the queued messages first, then closes with `code`."""
    session.closed = True
    writer = session.writer_task
    try:
        session.outbox.put_nowait(CloseRequest(code))
    except asyncio.QueueFull:
        writer = None
    if writer:
        try:
            await asyncio.wait_for(asyncio.shield(writer), CLOSE_FLUSH_TIMEOUT_S)
            return
        except TimeoutError:
            logger.warning("Session %s did not drain its messages before closing", session.session_id)
    if session.writer_task:
        session.writer_task.cancel()
    await close_quietly(session.websocket, code)


async def send_to(session: ClientSession, data: dict[str, Any]) -> bool:
    """Queues a message for a client without waiting for it to be written.

    A client whose queue is full is not reading: it is disconnected like any other
    dropped client, so it never blocks whoever sends to it.
    """
    if session.closed:
        return False
    try:
        session.outbox.put_nowait(data)
        return True
    except asyncio.QueueFull:
        logger.warning(
            "Session %s has %d unread messages; disconnecting it",
            session.session_id,
            limits.OUTBOUND_QUEUE_MAX,
        )
        await drop_session(session, limits.CLOSE_POLICY_VIOLATION)
        return False


async def send_to_id(session_id: str, data: dict[str, Any]) -> bool:
    session = manager.get_by_id(session_id)
    return await send_to(session, data) if session else False


async def send_error(session: ClientSession, code: ErrorCode, message: str) -> None:
    logger.warning("Sending error code=%s message=%s", code.value, message)
    err = ErrorMessage(code=code, message=message)
    await send_to(session, err.model_dump())


def hold_pair(session: ClientSession, close_code: int) -> bool:
    """Keeps the pair of a client that lost its connection, for a limited time. Returns False if it must end."""
    if session.closed or session.state != ClientState.PAIRED or close_code in limits.DELIBERATE_CLOSE_CODES:
        return False
    session.stop()
    manager.aliases.release(session.alias_token)
    session.hold_timer = asyncio.get_running_loop().call_later(
        limits.PAIR_HOLD_S,
        lambda: spawn(handle_disconnect(session.session_id)),
    )
    logger.info(
        "Client %s (%s) lost its connection (code %d); holding its pair",
        session.display_name,
        session.session_id,
        close_code,
    )
    return True


async def release_partner(partner: ClientSession, message: str) -> None:
    """Ends the pair for the other side: a connected client returns to idle, an absent one is removed."""
    if partner.is_held:
        manager.unregister(partner.session_id)
        partner.stop()
        logger.info("Removed absent partner %s (%s)", partner.display_name, partner.session_id)
        return
    partner.reset()
    logger.info("Notifying partner %s (%s) that the pair ended", partner.display_name, partner.session_id)
    await send_to(partner, PeerDisconnectedMessage(message=message).model_dump())


async def handle_disconnect(session_id: str) -> None:
    session = manager.unregister(session_id)
    if not session:
        return

    session.stop()
    manager.aliases.release(session.alias_token)
    logger.info("Client disconnected: %s (%s)", session.display_name, session.session_id)

    # Notify active partner if paired
    if session.paired_peer_id:
        partner = manager.get_by_id(session.paired_peer_id)
        if partner:
            await release_partner(partner, "Your peer has disconnected")

    # Cancel pending request if in negotiation
    elif session.pending_peer_id:
        target = manager.get_by_id(session.pending_peer_id)
        if target:
            target.reset()
            logger.info("Canceling pending request with %s due to disconnect", target.session_id)
            rej = PairRejectedMessage(
                fromSessionId=session.session_id,
                message="Peer disconnected while request was pending",
            )
            await send_to(target, rej.model_dump())


async def drop_session(session: ClientSession, code: int) -> None:
    """Removes the session at once, then closes its socket without waiting for the client."""
    await handle_disconnect(session.session_id)
    spawn(close_quietly(session.websocket, code))


def is_idle_expired(session: ClientSession) -> bool:
    return session.state == ClientState.IDLE and time.monotonic() - session.last_activity >= limits.IDLE_TIMEOUT_S


async def close_if_idle(session: ClientSession) -> None:
    # Checked again: a message may have been handled since the timer fired
    if session.closed or not is_idle_expired(session):
        watch_idle(session)
        return
    logger.info("Closing idle session %s", session.session_id)
    await drop_session(session, limits.CLOSE_IDLE)


def watch_idle(session: ClientSession) -> None:
    """Closes the session once it has been idle for the whole timeout; otherwise checks again later."""
    if session.closed:
        return
    if is_idle_expired(session):
        spawn(close_if_idle(session))
        return
    remaining = session.last_activity + limits.IDLE_TIMEOUT_S - time.monotonic()
    delay = remaining if remaining > 0 else limits.IDLE_TIMEOUT_S
    session.idle_timer = asyncio.get_running_loop().call_later(delay, watch_idle, session)


async def send_welcome(session: ClientSession) -> None:
    welcome = WelcomeMessage(
        sessionId=session.session_id,
        displayName=session.display_name,
        aliasToken=session.alias_token,
    )
    await send_to(session, welcome.model_dump())


async def handle_resume_alias(session: ClientSession, msg: ResumeAliasClientMessage) -> None:
    if session.state != ClientState.IDLE or session.alias_resume_used:
        await send_error(session, ErrorCode.INVALID_STATE, "The alias can be recovered only once, before pairing")
        return
    session.alias_resume_used = True

    alias = manager.aliases.recover(msg.token)
    if alias is None:
        logger.info("Session %s presented an unknown or expired alias token", session.session_id)
    elif alias != session.display_name:
        holder = manager.find_peer(alias)
        if holder:
            logger.info("Session %s replaces %s as %s", session.session_id, holder.session_id, alias)
            # Unregistered before the rename, so its later cleanup cannot remove the alias again
            await drop_session(holder, limits.CLOSE_REPLACED)
        manager.aliases.forget(session.display_name)
        manager.rename(session, alias)
        manager.aliases.hold(msg.token)
        session.alias_token = msg.token
        logger.info("Session %s recovered alias %s", session.session_id, alias)
    await send_welcome(session)


async def handle_resume_pair(session: ClientSession, msg: ResumePairClientMessage) -> None:
    if session.state != ClientState.IDLE or session.pair_resume_used:
        await send_error(session, ErrorCode.INVALID_STATE, "A pair can be resumed only once, before pairing")
        return
    session.pair_resume_used = True

    previous = manager.find_by_pair_token(msg.token)
    partner = manager.get_by_id(previous.paired_peer_id) if previous and previous.paired_peer_id else None
    if not previous or not partner:
        logger.info("Session %s presented a token of no current pair", session.session_id)
        await send_to(session, PairResumeFailedMessage().model_dump())
        return

    # Unregistered before the rename, so its later cleanup cannot remove the alias or end the pair
    manager.unregister(previous.session_id)
    was_connected = not previous.is_held
    previous.stop()
    if was_connected:
        spawn(close_quietly(previous.websocket, limits.CLOSE_REPLACED))

    manager.aliases.forget(session.display_name)
    manager.rename(session, previous.display_name)
    manager.aliases.hold(previous.alias_token)
    session.alias_token = previous.alias_token
    session.set_paired(partner.session_id)
    # The same token: the client may drop again before it reads this answer
    session.pair_token = previous.pair_token
    partner.paired_peer_id = session.session_id
    logger.info("Session %s resumed the pair of %s (%s)", session.session_id, session.display_name, previous.session_id)

    await send_welcome(session)
    for member, peer in ((session, partner), (partner, session)):
        resumed = PairResumedMessage(peerId=peer.session_id, peerDisplayName=peer.display_name)
        await send_to(member, resumed.model_dump())


async def expire_pair_request(requester_id: str, target_id: str) -> None:
    requester = manager.get_by_id(requester_id)
    target = manager.get_by_id(target_id)
    if (
        not requester
        or not target
        or requester.state != ClientState.OUTGOING_REQUEST
        or requester.pending_peer_id != target_id
        or target.state != ClientState.INCOMING_REQUEST
        or target.pending_peer_id != requester_id
    ):
        return

    logger.info("Pairing request %s -> %s expired", requester_id, target_id)
    requester.reset()
    target.reset()
    message = "Pairing request expired without an answer"
    await send_to(requester, PairRejectedMessage(fromSessionId=target_id, message=message, reason="timeout").model_dump())
    await send_to(target, PairRejectedMessage(fromSessionId=requester_id, message=message, reason="timeout").model_dump())


async def handle_request_pair(session: ClientSession, msg: RequestPairClientMessage) -> None:
    logger.info("Pairing requested by %s (%s) -> target: '%s'", session.display_name, session.session_id, msg.target)

    if not session.pair_request_bucket.try_take():
        logger.warning("Rate-limited pairing request from %s", session.session_id)
        await send_error(session, ErrorCode.RATE_LIMITED, "Too many pairing requests; wait a minute")
        return

    if session.state != ClientState.IDLE:
        logger.warning("Rejected pairing request from %s: invalid state '%s'", session.session_id, session.state.value)
        await send_error(session, ErrorCode.INVALID_STATE, f"Cannot request pairing while in state '{session.state.value}'")
        return

    target_peer = manager.find_peer(msg.target)
    if (
        not target_peer
        or target_peer.session_id == session.session_id
        or target_peer.state != ClientState.IDLE
    ):
        logger.warning(
            "Pairing target '%s' unavailable (exists=%s, self=%s, target_state=%s)",
            msg.target,
            target_peer is not None,
            target_peer.session_id == session.session_id if target_peer else False,
            target_peer.state.value if target_peer else "none",
        )
        await send_error(session, ErrorCode.PEER_UNAVAILABLE, "Peer is offline, busy, or unavailable")
        return

    session.set_pending(ClientState.OUTGOING_REQUEST, target_peer.session_id)
    target_peer.set_pending(ClientState.INCOMING_REQUEST, session.session_id)
    timer = asyncio.get_running_loop().call_later(
        limits.PAIR_REQUEST_TIMEOUT_S,
        lambda: spawn(expire_pair_request(session.session_id, target_peer.session_id)),
    )
    session.pair_timer = timer
    target_peer.pair_timer = timer

    logger.info("Forwarding incoming_request from %s to %s", session.session_id, target_peer.session_id)
    req_msg = IncomingRequestMessage(
        fromSessionId=session.session_id,
        fromDisplayName=session.display_name,
    )
    await send_to(target_peer, req_msg.model_dump())


async def handle_accept_pair(session: ClientSession, msg: AcceptPairClientMessage) -> None:
    logger.info("Accept pair from %s (%s) for initiator %s", session.display_name, session.session_id, msg.fromSessionId)

    if session.state != ClientState.INCOMING_REQUEST or session.pending_peer_id != msg.fromSessionId:
        logger.warning("Accept pair rejected: %s state is '%s', pending is '%s'", session.session_id, session.state.value, session.pending_peer_id)
        await send_error(session, ErrorCode.INVALID_STATE, "No pending request from this peer to accept")
        return

    initiator = manager.get_by_id(msg.fromSessionId)
    if not initiator or initiator.state != ClientState.OUTGOING_REQUEST:
        session.reset()
        logger.warning("Initiator %s not found or not in outgoing_request state", msg.fromSessionId)
        await send_error(session, ErrorCode.PEER_UNAVAILABLE, "Peer is offline, busy, or unavailable")
        return

    # Pair both peers
    session_token = session.set_paired(initiator.session_id)
    initiator_token = initiator.set_paired(session.session_id)
    logger.info("Successfully paired %s <--> %s", session.display_name, initiator.display_name)

    # Notify initiator (initiator: True)
    init_msg = PairAcceptedMessage(
        peerId=session.session_id,
        peerDisplayName=session.display_name,
        initiator=True,
        pairToken=initiator_token,
    )
    await send_to(initiator, init_msg.model_dump())

    # Notify target (initiator: False)
    target_msg = PairAcceptedMessage(
        peerId=initiator.session_id,
        peerDisplayName=initiator.display_name,
        initiator=False,
        pairToken=session_token,
    )
    await send_to(session, target_msg.model_dump())


async def handle_reject_pair(session: ClientSession, msg: RejectPairClientMessage) -> None:
    logger.info("Reject pair from %s for initiator %s", session.session_id, msg.fromSessionId)

    if session.state != ClientState.INCOMING_REQUEST or session.pending_peer_id != msg.fromSessionId:
        logger.warning("Reject pair invalid state: %s state='%s'", session.session_id, session.state.value)
        await send_error(session, ErrorCode.INVALID_STATE, "No pending request from this peer to reject")
        return

    initiator = manager.get_by_id(msg.fromSessionId)
    session.reset()

    if initiator and initiator.state == ClientState.OUTGOING_REQUEST:
        initiator.reset()
        logger.info("Notifying initiator %s that request was rejected", initiator.session_id)
        rej = PairRejectedMessage(
            fromSessionId=session.session_id,
            message="Peer declined the connection request",
        )
        await send_to(initiator, rej.model_dump())


async def handle_signal(session: ClientSession, msg: SignalClientMessage) -> None:
    if session.state != ClientState.PAIRED or not session.paired_peer_id:
        logger.warning("Signal '%s' rejected from %s (%s): client is in state '%s', not paired", msg.signalType, session.display_name, session.session_id, session.state.value)
        await send_error(session, ErrorCode.NOT_PAIRED, "Attempted to send a WebRTC signal without an active pair")
        return

    logger.debug("Relaying signal '%s' from %s (%s) -> partner %s", msg.signalType, session.display_name, session.session_id, session.paired_peer_id)
    sig_msg = SignalMessage(
        fromSessionId=session.session_id,
        signalType=msg.signalType,
        payload=msg.payload,
    )
    sent = await send_to_id(session.paired_peer_id, sig_msg.model_dump())
    if not sent:
        logger.error("Failed to relay signal '%s' to peer %s (peer socket unreachable)", msg.signalType, session.paired_peer_id)


async def handle_leave_pair(session: ClientSession) -> None:
    logger.info("Client %s (%s) requested leave_pair (current state: %s, paired_peer: %s)", session.display_name, session.session_id, session.state.value, session.paired_peer_id)
    if session.state == ClientState.PAIRED and session.paired_peer_id:
        partner = manager.get_by_id(session.paired_peer_id)
        session.reset()
        if partner:
            await release_partner(partner, "Your peer left the session")
    elif session.pending_peer_id:
        partner = manager.get_by_id(session.pending_peer_id)
        session.reset()
        if partner:
            partner.reset()
            logger.info("Canceling pending request with %s on leave_pair", partner.session_id)
            rej = PairRejectedMessage(
                fromSessionId=session.session_id,
                message="Pairing request was cancelled",
            )
            await send_to(partner, rej.model_dump())
    else:
        session.reset()


async def reject_invalid(session: ClientSession, message: str) -> bool:
    """Replies INVALID_MESSAGE, or closes the session once it sends too many. Returns False when closed."""
    if not session.invalid_bucket.try_take():
        logger.warning("Session %s sent too many invalid messages; closing", session.session_id)
        await close_session(session, limits.CLOSE_POLICY_VIOLATION)
        return False
    await send_error(session, ErrorCode.INVALID_MESSAGE, message)
    return True


@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket):
    await websocket.accept()

    if len(manager.sessions) >= limits.MAX_SESSIONS:
        # Accept first: a refused handshake reaches the browser only as code 1006.
        logger.warning("Session cap of %d reached; refusing a new connection", limits.MAX_SESSIONS)
        await websocket.close(code=limits.CLOSE_TRY_AGAIN_LATER)
        return

    client_host = websocket.client.host if websocket.client else "unknown"
    client_port = websocket.client.port if websocket.client else "unknown"
    session_id = str(uuid.uuid4())
    display_name = generate_display_name()
    for _ in range(100):
        if not manager.is_alias_taken(display_name):
            break
        display_name = generate_display_name()
    else:
        display_name = f"User-{uuid.uuid4().hex[:8]}"

    session = ClientSession(
        session_id=session_id,
        display_name=display_name,
        alias_token=manager.aliases.issue(display_name),
        websocket=websocket,
    )
    manager.register(session)
    session.writer_task = asyncio.create_task(write_loop(session))
    watch_idle(session)
    logger.info(
        "New WebSocket client connected from %s:%s -> %s (%s) [Total active: %d]",
        client_host,
        client_port,
        display_name,
        session_id,
        len(manager.sessions),
    )

    await send_welcome(session)

    held = False
    try:
        while not session.closed:
            text_data = await websocket.receive_text()
            if session.closed:
                break
            session.touch()

            # Protect server memory from oversized payload DoS (uvicorn also caps frames at this size)
            payload_bytes = len(text_data.encode("utf-8"))
            if payload_bytes > MAX_MESSAGE_SIZE_BYTES:
                logger.warning(
                    "Oversized message (%d bytes) received from session %s. Exceeds limit of %d bytes; closing.",
                    payload_bytes,
                    session_id,
                    MAX_MESSAGE_SIZE_BYTES,
                )
                await close_session(session, limits.CLOSE_MESSAGE_TOO_BIG)
                break

            if not session.message_bucket.try_take():
                logger.warning("Session %s exceeded the message rate limit; closing", session_id)
                await close_session(session, limits.CLOSE_POLICY_VIOLATION)
                break

            try:
                raw_data = json.loads(text_data)
            except (ValueError, json.JSONDecodeError):
                logger.warning("Received invalid non-JSON payload from session %s", session_id)
                if not await reject_invalid(session, "Malformed JSON message"):
                    break
                continue
            if not isinstance(raw_data, dict):
                if not await reject_invalid(session, "Expected JSON object"):
                    break
                continue

            try:
                message = client_message_adapter.validate_python(raw_data)
            except ValidationError as val_err:
                logger.warning("Invalid message schema received from %s: %s", session_id, val_err.errors(include_input=False))
                if not await reject_invalid(session, "Invalid message schema or unknown type"):
                    break
                continue

            match message:
                case RequestPairClientMessage():
                    await handle_request_pair(session, message)
                case AcceptPairClientMessage():
                    await handle_accept_pair(session, message)
                case RejectPairClientMessage():
                    await handle_reject_pair(session, message)
                case SignalClientMessage():
                    await handle_signal(session, message)
                case LeavePairClientMessage():
                    await handle_leave_pair(session)
                case ResumeAliasClientMessage():
                    await handle_resume_alias(session, message)
                case ResumePairClientMessage():
                    await handle_resume_pair(session, message)

    except WebSocketDisconnect as err:
        held = hold_pair(session, err.code)
    except Exception:
        logger.exception("Unexpected error in websocket handler for session %s", session_id)
    finally:
        try:
            if not held:
                await handle_disconnect(session_id)
        except Exception:
            logger.exception("Error during disconnect cleanup for session %s", session_id)


def main():
    import uvicorn
    uvicorn.run(
        "backend.main:app",
        host="0.0.0.0",
        port=int(os.environ.get("PORT", "8000")),
        reload=os.environ.get("RELOAD", "").lower() in ("1", "true"),
        # Frames over this size are dropped before they are buffered (keep in sync with the Dockerfile)
        ws_max_size=MAX_MESSAGE_SIZE_BYTES,
        ws_ping_interval=limits.PING_INTERVAL_S,
        ws_ping_timeout=limits.PING_TIMEOUT_S,
    )


if __name__ == "__main__":
    main()
