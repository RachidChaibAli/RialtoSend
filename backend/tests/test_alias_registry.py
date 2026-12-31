import pytest

from backend import limits
from backend.alias_registry import AliasRegistry

ALIAS = "Red Fox#000001"


class FakeClock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


@pytest.fixture
def clock() -> FakeClock:
    return FakeClock()


@pytest.fixture
def registry(clock: FakeClock) -> AliasRegistry:
    return AliasRegistry(clock)


def test_token_recovers_its_alias(registry):
    token = registry.issue(ALIAS)
    assert registry.recover(token) == ALIAS
    assert registry.is_reserved(ALIAS.upper())


def test_unknown_token_recovers_nothing(registry):
    registry.issue(ALIAS)
    assert registry.recover("unknown") is None
    assert registry.recover(ALIAS) is None


def test_alias_is_kept_for_the_away_time_after_the_owner_leaves(registry, clock):
    token = registry.issue(ALIAS)
    clock.now += 3 * limits.ALIAS_AWAY_TTL_S
    registry.release(token)
    clock.now += limits.ALIAS_AWAY_TTL_S - 1
    assert registry.recover(token) == ALIAS
    assert registry.is_reserved(ALIAS)
    clock.now += 1
    assert registry.recover(token) is None
    assert not registry.is_reserved(ALIAS)


def test_returning_restarts_the_away_time(registry, clock):
    token = registry.issue(ALIAS)
    for _ in range(3):
        registry.release(token)
        clock.now += limits.ALIAS_AWAY_TTL_S - 1
        assert registry.recover(token) == ALIAS
        registry.hold(token)


def test_returning_does_not_extend_the_maximum_age(registry, clock):
    token = registry.issue(ALIAS)
    clock.now += limits.ALIAS_MAX_AGE_S - 10
    registry.release(token)
    registry.hold(token)
    registry.release(token)
    clock.now += 9
    assert registry.recover(token) == ALIAS
    clock.now += 1
    assert registry.recover(token) is None
    assert not registry.is_reserved(ALIAS)


def test_maximum_age_applies_while_connected(registry, clock):
    token = registry.issue(ALIAS)
    clock.now += limits.ALIAS_MAX_AGE_S
    assert registry.recover(token) is None


def test_dropping_an_expired_token_keeps_the_new_owner_of_its_alias(registry, clock):
    old = registry.issue(ALIAS)
    clock.now += limits.ALIAS_MAX_AGE_S - 10
    registry.release(registry.issue("Red Fox#000002"))
    registry.release(old)
    clock.now += 10
    new = registry.issue(ALIAS)
    clock.now += limits.ALIAS_AWAY_TTL_S
    registry.issue("Red Fox#000003")
    assert registry.recover(old) is None
    assert registry.recover(new) == ALIAS
    assert registry.is_reserved(ALIAS)


def test_forget_releases_the_alias(registry):
    token = registry.issue(ALIAS)
    registry.forget(ALIAS)
    registry.forget(ALIAS)
    assert registry.recover(token) is None
    assert not registry.is_reserved(ALIAS)


def test_oldest_token_is_forgotten_at_the_limit(monkeypatch, registry):
    monkeypatch.setattr(limits, "MAX_ALIAS_TOKENS", 2)
    tokens = [registry.issue(f"Red Fox#00000{i}") for i in range(3)]
    assert [registry.recover(token) for token in tokens] == [None, "Red Fox#000001", "Red Fox#000002"]


def test_absent_owners_are_forgotten_before_connected_ones(monkeypatch, registry):
    monkeypatch.setattr(limits, "MAX_ALIAS_TOKENS", 2)
    connected = registry.issue("Red Fox#000001")
    absent = registry.issue("Red Fox#000002")
    registry.release(absent)
    registry.issue("Red Fox#000003")
    assert registry.recover(connected) == "Red Fox#000001"
    assert registry.recover(absent) is None
