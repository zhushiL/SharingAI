"""Launcher checks run without starting or stopping the user's server."""

import json
from types import SimpleNamespace

import pytest

import launch


def test_import_has_no_cli_side_effects():
    assert callable(launch.main)


def test_stop_ignores_reused_pid(tmp_path, monkeypatch):
    record = tmp_path / "server.json"
    record.write_text(json.dumps({"pid": 12345, "root": str(launch.BASE)}))
    monkeypatch.setattr(
        launch.subprocess, "run", lambda *a, **kw: SimpleNamespace(stdout="other-app")
    )
    monkeypatch.setattr(launch.os, "kill", lambda *a: pytest.fail("must not signal another app"))
    launch.stop_server(record)
    assert not record.exists()


def test_stop_rejects_foreign_record(tmp_path):
    record = tmp_path / "server.json"
    record.write_text(json.dumps({"pid": 12345, "root": "/another/project"}))
    with pytest.raises(RuntimeError, match="不匹配"):
        launch.stop_server(record)
    assert record.exists()


def test_health_requires_matching_project(monkeypatch):
    import io

    payload = json.dumps({"app": "SharingAI", "root": "/another/project"}).encode()
    monkeypatch.setattr(launch.urllib.request, "urlopen", lambda *a, **kw: io.BytesIO(payload))
    assert not launch.is_running("http://127.0.0.1:8765")


@pytest.mark.parametrize(
    "app_name,format_name,version,expected",
    [
        ("SharingAI", "lerobot-subtasks", 3, True),
        ("TacStudio", "lerobot-subtasks", 3, False),
        ("SharingAI", "lerobot-subtasks", 2, False),
        ("SharingAI", None, None, False),
    ],
)
def test_health_accepts_only_current_application_protocol(
    monkeypatch, app_name, format_name, version, expected
):
    import io

    payload = json.dumps(
        {
            "app": app_name,
            "root": str(launch.BASE),
            "annotationFormat": format_name,
            "annotationVersion": version,
        }
    ).encode()
    monkeypatch.setattr(launch.urllib.request, "urlopen", lambda *a, **kw: io.BytesIO(payload))
    assert launch.is_running("http://127.0.0.1:8765") is expected
