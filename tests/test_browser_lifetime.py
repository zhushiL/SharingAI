"""Browser ownership, refresh grace and cross-origin protection."""

import asyncio

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from backend.app import app
from backend.browser_lifetime import BrowserLifetime


def test_waits_for_first_browser_and_keeps_multiple_tabs_alive():
    now = [0.0]
    lifetime = BrowserLifetime(clock=lambda: now[0])
    now[0] = 1000
    assert not lifetime.should_stop()
    lifetime.connected()
    lifetime.connected()
    lifetime.disconnected()
    now[0] += 1000
    assert not lifetime.should_stop()
    lifetime.disconnected()
    now[0] += 4.9
    assert not lifetime.should_stop()
    now[0] += 0.1
    assert lifetime.should_stop()


def test_refresh_cancels_pending_shutdown():
    now = [0.0]
    lifetime = BrowserLifetime(clock=lambda: now[0])
    lifetime.connected()
    lifetime.disconnected()
    now[0] = 4
    lifetime.connected()
    now[0] = 1000
    assert not lifetime.should_stop()
    lifetime.disconnected()
    now[0] += 5
    assert lifetime.should_stop()


def test_watcher_requests_shutdown_once():
    async def run():
        lifetime = BrowserLifetime(grace=0)
        lifetime.connected()
        lifetime.disconnected()
        calls = []
        await asyncio.wait_for(lifetime.watch(lambda: calls.append(True)), timeout=2)
        assert calls == [True]

    asyncio.run(run())


def test_websocket_tracks_tabs(monkeypatch):
    monkeypatch.delenv("SHARINGAI_AUTO_STOP", raising=False)
    with TestClient(app) as client:
        headers = {"origin": "http://testserver"}
        with client.websocket_connect("/api/browser", headers=headers):
            with client.websocket_connect("/api/browser", headers=headers):
                assert app.state.browser_lifetime.connections == 2
            assert app.state.browser_lifetime.connections == 1
        assert app.state.browser_lifetime.connections == 0
        assert app.state.browser_lifetime.deadline is not None


@pytest.mark.parametrize("origin", [None, "https://untrusted.example"])
def test_rejects_foreign_websocket_without_starting_shutdown(monkeypatch, origin):
    monkeypatch.delenv("SHARINGAI_AUTO_STOP", raising=False)
    with TestClient(app) as client:
        headers = {"origin": origin} if origin else {}
        with pytest.raises(WebSocketDisconnect):
            with client.websocket_connect("/api/browser", headers=headers):
                pytest.fail("foreign websocket accepted")
        assert app.state.browser_lifetime.deadline is None
