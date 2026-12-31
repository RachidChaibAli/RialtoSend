import asyncio
import importlib
import logging
import time

import pytest
from starlette.websockets import WebSocketDisconnect

from backend import limits
from backend.main import manager, watch_idle
from backend.manager import ClientSession
from backend.schemas import ClientState


@pytest.fixture(autouse=True)
def clean_manager():
    manager.sessions.clear()
    manager.display_name_to_id.clear()
    yield
    manager.sessions.clear()
    manager.display_name_to_id.clear()


def resume(ws, token):
    """Reads the first welcome, presents the token and returns both welcomes."""
    first = ws.receive_json()
    ws.send_json({"type": "resume_alias", "token": token})
    return first, ws.receive_json()


def pair(ws_a, ws_b, target_id, requester_id):
    ws_a.send_json({"type": "request_pair", "target": target_id})
    ws_b.receive_json()  # incoming_request
    ws_b.send_json({"type": "accept_pair", "fromSessionId": requester_id})
    ws_a.receive_json()  # pair_accepted
    ws_b.receive_json()  # pair_accepted


def wait_for_no_sessions():
    deadline = time.monotonic() + 2
    while manager.sessions and time.monotonic() < deadline:
        time.sleep(0.01)
    assert not manager.sessions


def test_alias_is_recovered_after_a_drop(client, caplog):
    caplog.set_level(logging.DEBUG)
    with client.websocket_connect("/ws") as ws:
        before = ws.receive_json()
    wait_for_no_sessions()
    with client.websocket_connect("/ws") as ws:
        first, second = resume(ws, before["aliasToken"])
        assert second["type"] == "welcome"
        assert second["displayName"] == before["displayName"]
        assert second["aliasToken"] == before["aliasToken"]
        assert second["sessionId"] == first["sessionId"] != before["sessionId"]
        # The temporary alias is released
        assert not manager.is_alias_taken(first["displayName"])
    # The backend's own logs only: the test client logs the frames it sends
    logged = "\n".join(r.getMessage() for r in caplog.records if r.name == "rialtosend.backend")
    assert "recovered alias" in logged
    assert before["aliasToken"] not in logged


def test_unknown_token_keeps_the_new_alias(client):
    with client.websocket_connect("/ws") as ws:
        first, second = resume(ws, "unknown")
        assert second == first


@pytest.mark.parametrize("limit", ["ALIAS_AWAY_TTL_S", "ALIAS_MAX_AGE_S"])
def test_expired_token_gives_a_new_alias(monkeypatch, client, limit):
    monkeypatch.setattr(limits, limit, 0.05)
    with client.websocket_connect("/ws") as ws:
        before = ws.receive_json()
    time.sleep(0.1)
    with client.websocket_connect("/ws") as ws:
        first, second = resume(ws, before["aliasToken"])
        assert second["displayName"] == first["displayName"]


def test_second_resume_is_refused(client):
    with client.websocket_connect("/ws") as ws:
        _, second = resume(ws, "unknown")
        ws.send_json({"type": "resume_alias", "token": second["aliasToken"]})
        assert ws.receive_json()["code"] == "INVALID_STATE"


def test_resume_is_refused_while_not_idle(client):
    with client.websocket_connect("/ws") as ws_a, client.websocket_connect("/ws") as ws_b:
        welcome_a, welcome_b = ws_a.receive_json(), ws_b.receive_json()
        ws_a.send_json({"type": "request_pair", "target": welcome_b["sessionId"]})
        ws_b.receive_json()  # incoming_request
        ws_a.send_json({"type": "resume_alias", "token": welcome_b["aliasToken"]})
        assert ws_a.receive_json()["code"] == "INVALID_STATE"
        assert manager.get_by_id(welcome_a["sessionId"]).display_name == welcome_a["displayName"]


def test_recovery_replaces_the_old_connection(client):
    with client.websocket_connect("/ws") as ws_peer, client.websocket_connect("/ws") as ws_new:
        peer = ws_peer.receive_json()
        with client.websocket_connect("/ws") as ws_old:
            old = ws_old.receive_json()
            pair(ws_peer, ws_old, old["sessionId"], peer["sessionId"])
            _, recovered = resume(ws_new, old["aliasToken"])
            assert recovered["displayName"] == old["displayName"]
            assert ws_peer.receive_json()["type"] == "peer_disconnected"
            with pytest.raises(WebSocketDisconnect) as closed:
                ws_old.receive_json()
            assert closed.value.code == limits.CLOSE_REPLACED
        # The old socket's handler has finished by now; the alias must still reach the new one
        ws_peer.send_json({"type": "request_pair", "target": old["displayName"]})
        assert ws_new.receive_json()["type"] == "incoming_request"


def draw_names(monkeypatch, *names):
    pending = iter(names)
    # backend/__init__ exports a function named main, which hides the module
    monkeypatch.setattr(importlib.import_module("backend.main"), "generate_display_name", lambda: next(pending))


def test_alias_of_an_absent_owner_is_not_assigned(monkeypatch, client):
    draw_names(monkeypatch, "Red Fox#000001", "Red Fox#000001", "Red Fox#000002")
    with client.websocket_connect("/ws") as ws:
        ws.receive_json()
    wait_for_no_sessions()
    with client.websocket_connect("/ws") as ws:
        assert ws.receive_json()["displayName"] == "Red Fox#000002"


def test_alias_is_held_while_connected_and_released_after_the_maximum_age(monkeypatch, client):
    monkeypatch.setattr(limits, "ALIAS_MAX_AGE_S", 0.05)
    draw_names(monkeypatch, "Red Fox#000001", "Red Fox#000001", "Red Fox#000002", "Red Fox#000001")
    with client.websocket_connect("/ws") as ws_owner:
        ws_owner.receive_json()
        time.sleep(0.1)
        with client.websocket_connect("/ws") as ws:
            assert ws.receive_json()["displayName"] == "Red Fox#000002"
    wait_for_no_sessions()
    with client.websocket_connect("/ws") as ws:
        assert ws.receive_json()["displayName"] == "Red Fox#000001"


def test_idle_connection_is_closed(monkeypatch, client):
    monkeypatch.setattr(limits, "IDLE_TIMEOUT_S", 0.1)
    with client.websocket_connect("/ws") as ws:
        ws.receive_json()
        with pytest.raises(WebSocketDisconnect) as closed:
            ws.receive_json()
        assert closed.value.code == limits.CLOSE_IDLE
        assert not manager.sessions


def test_alias_is_recovered_after_an_idle_close(monkeypatch, client):
    monkeypatch.setattr(limits, "IDLE_TIMEOUT_S", 0.3)
    monkeypatch.setattr(limits, "ALIAS_AWAY_TTL_S", 0.3)
    with client.websocket_connect("/ws") as ws:
        before = ws.receive_json()
        with pytest.raises(WebSocketDisconnect):
            ws.receive_json()
    with client.websocket_connect("/ws") as ws:
        _, second = resume(ws, before["aliasToken"])
        assert second["displayName"] == before["displayName"]


def test_recovered_alias_is_held_until_its_owner_leaves_again(monkeypatch, client):
    monkeypatch.setattr(limits, "ALIAS_AWAY_TTL_S", 0.2)
    with client.websocket_connect("/ws") as ws_old:
        before = ws_old.receive_json()
        with client.websocket_connect("/ws") as ws_new:
            resume(ws_new, before["aliasToken"])
            time.sleep(0.3)
            assert manager.aliases.recover(before["aliasToken"]) == before["displayName"]


def test_activity_postpones_the_idle_close(monkeypatch, client):
    monkeypatch.setattr(limits, "IDLE_TIMEOUT_S", 0.4)
    with client.websocket_connect("/ws") as ws:
        ws.receive_json()
        time.sleep(0.25)
        ws.send_json({"type": "leave_pair"})
        time.sleep(0.25)
        assert len(manager.sessions) == 1
        with pytest.raises(WebSocketDisconnect):
            ws.receive_json()


def test_paired_connections_stay_open_and_unpairing_restarts_the_period(monkeypatch, client):
    monkeypatch.setattr(limits, "IDLE_TIMEOUT_S", 0.3)
    with client.websocket_connect("/ws") as ws_a, client.websocket_connect("/ws") as ws_b:
        welcome_a, welcome_b = ws_a.receive_json(), ws_b.receive_json()
        pair(ws_a, ws_b, welcome_b["sessionId"], welcome_a["sessionId"])
        time.sleep(0.5)
        assert len(manager.sessions) == 2
        ws_a.send_json({"type": "leave_pair"})
        assert ws_b.receive_json()["type"] == "peer_disconnected"
        time.sleep(0.15)
        assert manager.get_by_id(welcome_b["sessionId"]) is not None
        with pytest.raises(WebSocketDisconnect) as closed:
            ws_b.receive_json()
        assert closed.value.code == limits.CLOSE_IDLE


class ClosableSocket:
    """Stands in for a client socket; the idle close only needs `close`."""

    def __init__(self):
        self.close_code = None

    async def close(self, code):
        self.close_code = code


@pytest.mark.asyncio
@pytest.mark.parametrize("change", ["pairing", "activity"])
async def test_activity_just_before_the_idle_close_keeps_the_session(monkeypatch, change):
    monkeypatch.setattr(limits, "IDLE_TIMEOUT_S", 60.0)
    session = ClientSession(session_id="a", display_name="Swift Otter#000001", websocket=ClosableSocket())
    session.last_activity = time.monotonic() - 61
    manager.register(session)

    watch_idle(session)
    # Handled after the timer fires and before the close runs
    if change == "pairing":
        session.set_pending(ClientState.OUTGOING_REQUEST, "b")
    else:
        session.touch()
    for _ in range(5):
        await asyncio.sleep(0)

    assert manager.get_by_id("a") is session
    assert session.websocket.close_code is None
    assert session.idle_timer is not None
    session.cancel_idle_timer()
