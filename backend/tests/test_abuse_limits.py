import asyncio
import time
from typing import Any

import pytest
from starlette.websockets import WebSocketDisconnect

from backend import limits
from backend.main import handle_signal, manager, write_loop
from backend.manager import ClientSession
from backend.schemas import ClientState, SignalClientMessage


@pytest.fixture(autouse=True)
def clean_manager():
    manager.sessions.clear()
    manager.display_name_to_id.clear()
    yield
    manager.sessions.clear()
    manager.display_name_to_id.clear()


def pair(ws_a, ws_b) -> tuple[dict[str, Any], dict[str, Any]]:
    welcome_a = ws_a.receive_json()
    welcome_b = ws_b.receive_json()
    ws_a.send_json({"type": "request_pair", "target": welcome_b["sessionId"]})
    ws_b.receive_json()  # incoming_request
    ws_b.send_json({"type": "accept_pair", "fromSessionId": welcome_a["sessionId"]})
    ws_a.receive_json()  # pair_accepted
    ws_b.receive_json()  # pair_accepted
    return welcome_a, welcome_b


def test_ice_candidate_burst_is_relayed(client):
    with client.websocket_connect("/ws") as ws_a, client.websocket_connect("/ws") as ws_b:
        pair(ws_a, ws_b)
        for i in range(40):
            ws_a.send_json({"type": "signal", "signalType": "ice-candidate", "payload": {"n": i}})
        received = [ws_b.receive_json()["payload"]["n"] for _ in range(40)]
        assert received == list(range(40))


def test_message_flood_closes_with_1008(client):
    with client.websocket_connect("/ws") as ws:
        ws.receive_json()  # welcome
        for _ in range(limits.MESSAGE_BURST + 50):
            ws.send_json({"type": "leave_pair"})
        with pytest.raises(WebSocketDisconnect) as closed:
            while True:
                ws.receive_json()
        assert closed.value.code == 1008


def test_repeated_malformed_messages_close_with_1008(client):
    with client.websocket_connect("/ws") as ws:
        ws.receive_json()  # welcome
        for _ in range(limits.INVALID_BURST + 1):
            ws.send_text("not json")
        for _ in range(limits.INVALID_BURST):
            err = ws.receive_json()
            assert err["code"] == "INVALID_MESSAGE"
        with pytest.raises(WebSocketDisconnect) as closed:
            ws.receive_json()
        assert closed.value.code == 1008


def test_session_cap_closes_with_1013(monkeypatch, client):
    monkeypatch.setattr(limits, "MAX_SESSIONS", 1)
    with client.websocket_connect("/ws") as ws_a:
        ws_a.receive_json()  # welcome
        with client.websocket_connect("/ws") as ws_b:
            with pytest.raises(WebSocketDisconnect) as closed:
                ws_b.receive_json()
            assert closed.value.code == 1013
        assert len(manager.sessions) == 1


def test_sixth_pair_request_within_a_minute_is_rate_limited(client):
    with client.websocket_connect("/ws") as ws_a, client.websocket_connect("/ws") as ws_b:
        ws_a.receive_json()
        welcome_b = ws_b.receive_json()
        for _ in range(limits.PAIR_REQUEST_BURST):
            ws_a.send_json({"type": "request_pair", "target": welcome_b["sessionId"]})
            assert ws_b.receive_json()["type"] == "incoming_request"
            ws_a.send_json({"type": "leave_pair"})
            assert ws_b.receive_json()["type"] == "pair_rejected"

        ws_a.send_json({"type": "request_pair", "target": welcome_b["sessionId"]})
        err = ws_a.receive_json()
        assert err["type"] == "error"
        assert err["code"] == "RATE_LIMITED"
        session_a = next(s for s in manager.sessions.values() if s.session_id != welcome_b["sessionId"])
        assert session_a.state == ClientState.IDLE
        assert manager.get_by_id(welcome_b["sessionId"]).state == ClientState.IDLE


def test_pending_request_expires(monkeypatch, client):
    monkeypatch.setattr(limits, "PAIR_REQUEST_TIMEOUT_S", 0.1)
    with client.websocket_connect("/ws") as ws_a, client.websocket_connect("/ws") as ws_b:
        welcome_a = ws_a.receive_json()
        welcome_b = ws_b.receive_json()
        ws_a.send_json({"type": "request_pair", "target": welcome_b["sessionId"]})
        assert ws_b.receive_json()["type"] == "incoming_request"

        expired_a = ws_a.receive_json()
        expired_b = ws_b.receive_json()
        assert expired_a == {
            "type": "pair_rejected",
            "fromSessionId": welcome_b["sessionId"],
            "message": "Pairing request expired without an answer",
            "reason": "timeout",
        }
        assert expired_b["type"] == "pair_rejected"
        assert expired_b["fromSessionId"] == welcome_a["sessionId"]
        assert expired_b["reason"] == "timeout"
        assert manager.get_by_id(welcome_a["sessionId"]).state == ClientState.IDLE
        assert manager.get_by_id(welcome_b["sessionId"]).state == ClientState.IDLE


def test_accept_before_timeout_cancels_it(monkeypatch, client):
    monkeypatch.setattr(limits, "PAIR_REQUEST_TIMEOUT_S", 0.2)
    with client.websocket_connect("/ws") as ws_a, client.websocket_connect("/ws") as ws_b:
        welcome_a, _ = pair(ws_a, ws_b)
        # Past the timeout, a signal is the next message: no pair_rejected was queued.
        time.sleep(0.4)
        ws_a.send_json({"type": "signal", "signalType": "offer", "payload": {}})
        assert ws_b.receive_json()["type"] == "signal"
        assert manager.get_by_id(welcome_a["sessionId"]).state == ClientState.PAIRED


class RecordingSocket:
    def __init__(self) -> None:
        self.sent: list[dict[str, Any]] = []

    async def send_json(self, data: dict[str, Any]) -> None:
        self.sent.append(data)

    async def close(self, code: int = 1000) -> None:
        return None


class StalledSocket(RecordingSocket):
    """A client that never reads: every write waits forever."""

    async def send_json(self, data: dict[str, Any]) -> None:
        await asyncio.Event().wait()


@pytest.mark.asyncio
async def test_slow_peer_is_disconnected_without_blocking_its_partner():
    fast_socket, stalled_socket = RecordingSocket(), StalledSocket()
    fast = ClientSession(session_id="fast", display_name="Fast Fox#000001", websocket=fast_socket)
    stalled = ClientSession(session_id="stalled", display_name="Calm Owl#000002", websocket=stalled_socket)
    for session in (fast, stalled):
        manager.register(session)
        session.writer_task = asyncio.create_task(write_loop(session))
    fast.set_paired("stalled")
    stalled.set_paired("fast")

    signal = SignalClientMessage(type="signal", signalType="ice-candidate", payload={})
    # One message is held by the stalled writer, then the queue fills up.
    for _ in range(limits.OUTBOUND_QUEUE_MAX + 2):
        await asyncio.wait_for(handle_signal(fast, signal), timeout=1)
        await asyncio.sleep(0)

    assert manager.get_by_id("stalled") is None
    await asyncio.sleep(0)
    assert fast_socket.sent[-1]["type"] == "peer_disconnected"
    assert fast.state == ClientState.IDLE
    fast.writer_task.cancel()
