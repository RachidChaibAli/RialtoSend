import pytest
from starlette.testclient import TestClient

from backend.main import app, manager


@pytest.fixture(autouse=True)
def clean_aliases():
    yield
    manager.aliases.clear()


@pytest.fixture
def client():
    # Entered once, so every WebSocket of a test runs on one event loop, as under uvicorn.
    # Without it each connection gets its own loop, and cross-session queues are not thread-safe.
    with TestClient(app) as test_client:
        yield test_client
