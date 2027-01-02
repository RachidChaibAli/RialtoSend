import logging
import time
from contextlib import contextmanager

import pytest
from starlette.websockets import WebSocketDisconnect

from backend import limits
from backend.main import manager
from backend.schemas import ClientState

# What uvicorn reports when the TCP connection ends without a close frame
NETWORK_LOST = 1005


@pytest.fixture(autouse=True)
def clean_manager():
    manager.sessions.clear()
    manager.display_name_to_id.clear()
    yield
    for session in manager.sessions.values():
        if session.hold_timer:
            session.hold_timer.cancel()
    manager.sessions.clear()
    manager.display_name_to_id.clear()


class Peer:
    """A connected client and what the server told it."""

    def __init__(self, ws):
        self.ws = ws
        self.welcome = ws.receive_json()
        self.pair_token = None

    @property
    def session(self):
        return manager.get_by_id(self.welcome["sessionId"])

    def drop(self, code=NETWORK_LOST):
        self.ws.close(code)


@contextmanager
def connected(client):
    with client.websocket_connect("/ws") as ws:
        yield Peer(ws)


@contextmanager
def paired(client):
    with connected(client) as a, connected(client) as b:
        a.ws.send_json({"type": "request_pair", "target": b.welcome["sessionId"]})
        b.ws.receive_json()  # incoming_request
        b.ws.send_json({"type": "accept_pair", "fromSessionId": a.welcome["sessionId"]})
        a.pair_token = a.ws.receive_json()["pairToken"]
        b.pair_token = b.ws.receive_json()["pairToken"]
        yield a, b


def wait_until(condition):
    deadline = time.monotonic() + 2
    while not condition() and time.monotonic() < deadline:
        time.sleep(0.01)
    assert condition()


def drop_and_wait(peer, code=NETWORK_LOST):
    session = peer.session
    peer.drop(code)
    wait_until(lambda: session.is_held)


def resume(peer, token):
    peer.ws.send_json({"type": "resume_pair", "token": token})
    return peer.ws.receive_json()


def assert_signal_relayed(sender, receiver):
    sender.ws.send_json({"type": "signal", "signalType": "offer", "payload": {"n": 1}})
    signal = receiver.ws.receive_json()
    assert signal["type"] == "signal"
    assert signal["fromSessionId"] == sender.welcome["sessionId"]


def assert_resumed(returned, partner, before):
    """Reads the answers to a successful resume_pair, whose first message was already read."""
    resumed = returned.ws.receive_json()
    assert resumed == {
        "type": "pair_resumed",
        "peerId": partner.welcome["sessionId"],
        "peerDisplayName": partner.welcome["displayName"],
    }
    assert partner.ws.receive_json() == {
        "type": "pair_resumed",
        "peerId": returned.welcome["sessionId"],
        "peerDisplayName": before["displayName"],
    }


def test_tokens_differ_and_end_with_the_pair(client):
    with paired(client) as (a, b):
        assert a.pair_token != b.pair_token
        a.ws.send_json({"type": "leave_pair"})
        assert b.ws.receive_json()["type"] == "peer_disconnected"
        with connected(client) as c:
            assert resume(c, a.pair_token) == {"type": "pair_resume_failed"}
            assert manager.find_by_pair_token(b.pair_token) is None


def test_return_in_time_resumes_the_pair(client, caplog):
    caplog.set_level(logging.DEBUG)
    with paired(client) as (a, b):
        drop_and_wait(a)
        with connected(client) as a2:
            welcome = resume(a2, a.pair_token)
            assert welcome["type"] == "welcome"
            assert welcome["displayName"] == a.welcome["displayName"]
            assert welcome["aliasToken"] == a.welcome["aliasToken"]
            # The next message B reads is pair_resumed: it was never told about the drop
            assert_resumed(a2, b, a.welcome)
            assert_signal_relayed(a2, b)
            assert_signal_relayed(b, a2)
            assert len(manager.sessions) == 2
            assert not manager.is_alias_taken(a2.welcome["displayName"])
    logged = "\n".join(r.getMessage() for r in caplog.records if r.name == "rialtosend.backend")
    assert "resumed the pair" in logged
    for secret in (a.pair_token, b.pair_token, a.welcome["aliasToken"]):
        assert secret not in logged


def test_pair_ends_when_the_client_does_not_return(monkeypatch, client):
    monkeypatch.setattr(limits, "PAIR_HOLD_S", 0.2)
    with paired(client) as (a, b):
        drop_and_wait(a)
        assert b.session.state == ClientState.PAIRED
        assert b.ws.receive_json()["type"] == "peer_disconnected"
        assert b.session.state == ClientState.IDLE
        assert a.session is None
        assert manager.find_peer(a.welcome["displayName"]) is None
        with connected(client) as a2:
            assert resume(a2, a.pair_token)["type"] == "pair_resume_failed"


@pytest.mark.parametrize("code", [1005, 1006, 1011])
def test_lost_connection_holds_the_pair(client, code):
    with paired(client) as (a, b):
        drop_and_wait(a, code)
        assert b.session.state == ClientState.PAIRED


def test_held_pair_is_unavailable_to_others(client):
    with paired(client) as (a, b), connected(client) as c:
        drop_and_wait(a)
        for target in (a, b):
            c.ws.send_json({"type": "request_pair", "target": target.welcome["displayName"]})
            assert c.ws.receive_json()["code"] == "PEER_UNAVAILABLE"


@pytest.mark.parametrize("code", [1000, 1001])
def test_deliberate_close_ends_the_pair_at_once(client, code):
    with paired(client) as (a, b):
        a.drop(code)
        assert b.ws.receive_json()["type"] == "peer_disconnected"
        assert a.session is None


@pytest.mark.parametrize("limit", ["flood", "size"])
def test_close_for_abuse_ends_the_pair_at_once(client, limit):
    with paired(client) as (a, b):
        if limit == "size":
            a.ws.send_text("x" * 65537)
        else:
            for _ in range(limits.INVALID_BURST + 1):
                a.ws.send_text("not json")
        assert b.ws.receive_json()["type"] == "peer_disconnected"
        assert manager.find_by_pair_token(a.pair_token) is None


def test_partner_leaves_during_the_hold(client):
    with paired(client) as (a, b):
        drop_and_wait(a)
        held = a.session
        b.ws.send_json({"type": "leave_pair"})
        wait_until(lambda: a.session is None)
        assert not held.is_held
        assert b.session.state == ClientState.IDLE
        with connected(client) as a2:
            assert resume(a2, a.pair_token)["type"] == "pair_resume_failed"
            # The alias can still be recovered
            a2.ws.send_json({"type": "resume_alias", "token": a.welcome["aliasToken"]})
            assert a2.ws.receive_json()["displayName"] == a.welcome["displayName"]


def test_partner_closes_its_tab_during_the_hold(client):
    with paired(client) as (a, b):
        drop_and_wait(a)
        held = a.session
        b.drop(1001)
        wait_until(lambda: not manager.sessions)
        assert not held.is_held
        assert not manager.display_name_to_id


def test_recovering_only_the_alias_ends_the_held_pair(client):
    with paired(client) as (a, b):
        drop_and_wait(a)
        held = a.session
        with connected(client) as a2:
            a2.ws.send_json({"type": "resume_alias", "token": a.welcome["aliasToken"]})
            assert a2.ws.receive_json()["displayName"] == a.welcome["displayName"]
            assert b.ws.receive_json()["type"] == "peer_disconnected"
            assert not held.is_held
            assert a2.session.state == b.session.state == ClientState.IDLE


def test_resume_replaces_a_socket_that_still_looks_open(client):
    with paired(client) as (a, b), connected(client) as a2:
        assert resume(a2, a.pair_token)["displayName"] == a.welcome["displayName"]
        assert_resumed(a2, b, a.welcome)
        with pytest.raises(WebSocketDisconnect) as closed:
            a.ws.receive_json()
        assert closed.value.code == limits.CLOSE_REPLACED
        a.drop()
        assert_signal_relayed(a2, b)
        assert manager.find_peer(a.welcome["displayName"]) is a2.session


def test_pair_survives_several_drops(client):
    with paired(client) as (a, b):
        drop_and_wait(a)
        with connected(client) as a2:
            resume(a2, a.pair_token)
            assert_resumed(a2, b, a.welcome)
            drop_and_wait(a2)
            with connected(client) as a3:
                assert resume(a3, a.pair_token)["displayName"] == a.welcome["displayName"]
                assert_resumed(a3, b, a.welcome)


def test_both_clients_drop_and_return(client):
    with paired(client) as (a, b):
        drop_and_wait(a)
        drop_and_wait(b)
        with connected(client) as a2, connected(client) as b2:
            resume(a2, a.pair_token)
            assert a2.ws.receive_json()["peerId"] == b.welcome["sessionId"]
            resume(b2, b.pair_token)
            assert b2.ws.receive_json()["peerId"] == a2.welcome["sessionId"]
            assert a2.ws.receive_json()["peerId"] == b2.welcome["sessionId"]
            assert_signal_relayed(a2, b2)


def test_both_clients_drop_and_one_returns(monkeypatch, client):
    monkeypatch.setattr(limits, "PAIR_HOLD_S", 0.3)
    with paired(client) as (a, b):
        drop_and_wait(a)
        drop_and_wait(b)
        with connected(client) as a2:
            resume(a2, a.pair_token)
            assert a2.ws.receive_json()["type"] == "pair_resumed"
            assert a2.ws.receive_json()["type"] == "peer_disconnected"
            assert list(manager.sessions) == [a2.welcome["sessionId"]]


def test_both_clients_drop_and_none_returns(monkeypatch, client):
    monkeypatch.setattr(limits, "PAIR_HOLD_S", 0.2)
    with paired(client) as (a, b):
        drop_and_wait(a)
        drop_and_wait(b)
        wait_until(lambda: not manager.sessions)
        assert not manager.display_name_to_id


def test_resume_keeps_an_alias_past_its_maximum_age(monkeypatch, client):
    monkeypatch.setattr(limits, "ALIAS_MAX_AGE_S", 0.05)
    with paired(client) as (a, b):
        time.sleep(0.1)
        drop_and_wait(a)
        with connected(client) as a2:
            assert resume(a2, a.pair_token)["displayName"] == a.welcome["displayName"]
            assert_resumed(a2, b, a.welcome)


def test_second_resume_and_resume_while_paired_are_refused(client):
    with paired(client) as (a, b), connected(client) as c:
        assert resume(c, "unknown")["type"] == "pair_resume_failed"
        assert resume(c, a.pair_token)["code"] == "INVALID_STATE"
        assert resume(b, a.pair_token)["code"] == "INVALID_STATE"
        assert a.session.paired_peer_id == b.welcome["sessionId"]
