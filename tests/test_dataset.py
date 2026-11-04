import hashlib
import json
import shutil
import sys
import time
from pathlib import Path

import av
import numpy as np
import pandas as pd
import pyarrow as pa
import pyarrow.parquet as pq
import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from backend import app as m


@pytest.fixture
def fixture(tmp_path, monkeypatch):
    monkeypatch.setattr(m, "DB", tmp_path / "workspace.sqlite3")
    m.initialize_database()
    root = tmp_path / "source"
    (root / "meta/episodes/chunk-000").mkdir(parents=True)
    (root / "data/chunk-000").mkdir(parents=True)
    (root / "videos/observation.images.head/chunk-000").mkdir(parents=True)
    info = {
        "codebase_version": "v3.0",
        "fps": 10,
        "total_episodes": 2,
        "total_frames": 20,
        "features": {
            "observation.images.head": {"dtype": "video", "shape": [48, 64, 3]},
            "action": {"dtype": "float32", "shape": [2]},
            "observation.state": {"dtype": "float32", "shape": [2]},
        },
        "video_path": "videos/{video_key}/chunk-{chunk_index:03d}/file-{file_index:03d}.mp4",
        "data_path": "data/chunk-{chunk_index:03d}/file-{file_index:03d}.parquet",
    }
    (root / "meta/info.json").write_text(json.dumps(info))
    video = root / "videos/observation.images.head/chunk-000/file-000.mp4"
    with av.open(str(video), "w") as c:
        stream = c.add_stream("libx264", rate=10)
        stream.width = 64
        stream.height = 48
        stream.pix_fmt = "yuv420p"
        for i in range(20):
            rgb = np.zeros((48, 64, 3), dtype=np.uint8)
            rgb[:] = [230, 30, 20] if i < 10 else [20, 50, 230]
            frame = av.VideoFrame.from_ndarray(rgb, format="rgb24")
            for packet in stream.encode(frame):
                c.mux(packet)
        for packet in stream.encode():
            c.mux(packet)
    for i, ep in enumerate([7, 42]):
        row = {
            "episode_index": ep,
            "length": 10,
            "dataset_from_index": i * 10,
            "dataset_to_index": (i + 1) * 10,
            "data/chunk_index": 0,
            "data/file_index": 0,
            "tasks": ["test task"],
            "videos/observation.images.head/chunk_index": 0,
            "videos/observation.images.head/file_index": 0,
            "videos/observation.images.head/from_timestamp": float(i),
            "videos/observation.images.head/to_timestamp": float(i + 1),
            "stats/action/mean": [0.5, 0.25],
            "custom_metadata": "preserve me",
        }
        pq.write_table(
            pa.Table.from_pylist([row]), root / f"meta/episodes/chunk-000/file-{i:03d}.parquet"
        )
    rows = [
        {
            "episode_index": ep,
            "frame_index": f,
            "timestamp": f / 10,
            "index": i * 10 + f,
            "action": [f, i],
            "observation.state": [f * 0.5, i],
        }
        for i, ep in enumerate([7, 42])
        for f in range(10)
    ]
    # Split the second episode across data files to exercise v3 shard filtering.
    pq.write_table(pa.Table.from_pylist(rows[:15]), root / "data/chunk-000/file-000.parquet")
    pq.write_table(pa.Table.from_pylist(rows[15:]), root / "data/chunk-000/file-001.parquet")
    with TestClient(m.app) as client:
        r = client.post("/api/open", json={"root": str(root)})
        assert r.status_code == 200, r.text
        yield client, r.json(), root


def seg(id, start, end, label):
    return {"id": id, "start": start, "end": end, "label": label, "zh": "测试"}


def save(client, d, ep, segments, revision=0, reviewed=False):
    return client.put(
        f"/api/datasets/{d['id']}/episodes/{ep}/annotations",
        json={
            "revision": revision,
            "segments": segments,
            "reviewed": reviewed,
        },
    )


def test_offsets_and_video_range(fixture):
    client, d, root = fixture
    ep = client.get(f"/api/datasets/{d['id']}/episodes/42").json()
    assert ep["timestamps"] == [i / 10 for i in range(10)]
    assert ep["videos"]["observation.images.head"]["start"] == 1
    r = client.get(ep["videos"]["observation.images.head"]["url"], headers={"Range": "bytes=0-99"})
    assert r.status_code == 206 and len(r.content) == 100
    import io

    from PIL import Image

    img = client.get(
        f"/api/datasets/{d['id']}/episodes/42/frame?camera=observation.images.head&frame=0"
    )
    a = np.array(Image.open(io.BytesIO(img.content)))
    assert a[:, :, 2].mean() > a[:, :, 0].mean() + 100


def test_validation_and_conflicts(fixture):
    client, d, _ = fixture
    assert save(client, d, 7, [seg("a", 0, 5, "one"), seg("b", 5, 9, "two")]).status_code == 422
    assert save(client, d, 7, [seg("a", 0, 10, "one")]).status_code == 422
    assert save(client, d, 7, [seg("a", 0, 8, "one")], reviewed=True).status_code == 422
    assert save(client, d, 7, [seg("a", 0, 9, "one")], reviewed=True).status_code == 200
    assert save(client, d, 7, [seg("a", 0, 9, "changed")]).status_code == 409
    assert client.get(f"/api/datasets/{d['id']}/episodes/7").json()["annotation"]["reviewed"]


def test_export_round_trip_and_unchanged_source(fixture, tmp_path):
    client, d, root = fixture
    source_hash = {
        str(p.relative_to(root)): hashlib.sha256(p.read_bytes()).hexdigest()
        for p in root.rglob("*")
        if p.is_file()
    }
    assert (
        save(
            client, d, 42, [seg("a", 0, 3, "Open lid"), seg("b", 4, 9, "Close lid")], reviewed=True
        ).status_code
        == 200
    )
    strict = client.post(
        f"/api/datasets/{d['id']}/export",
        json={"destination": str(tmp_path / "strict")},
    )
    assert strict.status_code == 422
    assert save(client, d, 7, [seg("c", 0, 9, "Open lid")]).status_code == 200
    dest = tmp_path / "export"
    result = client.post(f"/api/datasets/{d['id']}/export", json={"destination": str(dest)})
    assert result.status_code == 200, result.text
    jid = result.json()["job"]
    for _ in range(150):
        job = client.get("/api/jobs/" + jid).json()
        if job["state"] != "running":
            break
        time.sleep(0.02)
    assert job["state"] == "done", job
    assert (dest / "meta/sharingai/annotations.json").is_file()
    assert (dest / "meta/sharingai/export.json").is_file()
    assert not (dest / "meta/tacstudio").exists()
    for path, hash_ in source_hash.items():
        assert hashlib.sha256((root / path).read_bytes()).hexdigest() == hash_
        if not path.startswith("data/") and path != "meta/info.json":
            assert hashlib.sha256((dest / path).read_bytes()).hexdigest() == hash_
    tables = [pq.read_table(p) for p in sorted((dest / "meta/episodes").rglob("*.parquet"))]
    assert tables[0].schema == tables[1].schema
    assert not any("subtask" in name for table in tables for name in table.column_names)
    r = tables[1].to_pylist()[0]
    assert r["custom_metadata"] == "preserve me" and r["stats/action/mean"] == [0.5, 0.25]
    vocabulary = pd.read_parquet(dest / "meta/subtasks.parquet")
    assert vocabulary.index.name == "subtask"
    assert vocabulary.index.tolist() == ["Open lid", "Close lid"]
    assert vocabulary["subtask_index"].tolist() == [0, 1]
    assert json.loads((dest / "meta/info.json").read_text())["features"]["subtask_index"] == {
        "dtype": "int64",
        "shape": [1],
        "names": None,
    }
    for path in sorted((dest / "data").rglob("*.parquet")):
        table = pq.read_table(path)
        assert table.schema.field("subtask_index").type == pa.int64()
        original = pq.read_table(root / path.relative_to(dest))
        assert table.drop(["subtask_index"]).equals(original)
        for row in table.to_pylist():
            expected = (
                "Close lid"
                if row["episode_index"] == 42 and row["frame_index"] >= 4
                else "Open lid"
            )
            assert vocabulary.iloc[row["subtask_index"]].name == expected
    assert not list((dest / "meta").glob("temporal_proportions_*.json"))
    imported = client.post("/api/open", json={"root": str(dest)}).json()
    ann = client.get(f"/api/datasets/{imported['id']}/episodes/42").json()["annotation"]
    assert ann["segments"][1]["label"] == "Close lid" and ann["segments"][1]["zh"] == "测试"
    assert ann["reviewed"]
    sidecar = json.loads((dest / "meta/sharingai/annotations.json").read_text())
    assert sidecar["version"] == m.ANNOTATION_VERSION == 3
    assert sidecar["format"] == "lerobot-subtasks"
    assert all(
        set(annotation) == {"revision", "segments", "reviewed"}
        for annotation in sidecar["episodes"].values()
    )
    # A current-format export can itself be edited and exported with no conversion.
    notes = dest / "meta/sharingai/notes.txt"
    notes.write_text("user notes")
    second = tmp_path / "another location" / "new dataset"
    second.parent.mkdir()
    assert run_export(client, imported, second)["state"] == "done"
    restored = m.Dataset(str(second)).annotations[42]
    assert restored["reviewed"]
    assert restored["segments"][1] == ann["segments"][1]
    assert (second / "meta/sharingai/notes.txt").read_text() == "user notes"
    assert (
        client.post(f"/api/datasets/{d['id']}/export", json={"destination": str(dest)}).status_code
        == 422
    )
    assert (
        client.post(
            f"/api/datasets/{d['id']}/export", json={"destination": str(root / "bad")}
        ).status_code
        == 422
    )


def test_cross_origin_rejected(fixture):
    client, _, root = fixture
    assert (
        client.post(
            "/api/open", json={"root": str(root)}, headers={"Origin": "https://example.com"}
        ).status_code
        == 403
    )


def test_native_folder_picker_selection_and_cancel(fixture, monkeypatch):
    client, _, root = fixture
    seen = []

    def choose(initial, base, purpose):
        seen.append((initial, purpose))
        return str(root)

    monkeypatch.setattr(m, "choose_folder", choose)
    r = client.post("/api/folder-picker", json={"root": str(root / "does-not-exist")})
    assert r.status_code == 200 and r.json() == {"cancelled": False, "path": str(root)}
    assert seen == [(str(root), "open")]
    r = client.post("/api/folder-picker", json={"root": str(root.parent), "purpose": "export"})
    assert r.status_code == 200 and r.json()["path"] == str(root)
    assert seen[-1] == (str(root.parent), "export")
    monkeypatch.setattr(m, "choose_folder", lambda *_: None)
    assert client.post("/api/folder-picker", json={"root": str(root)}).json() == {"cancelled": True}


def test_native_picker_busy_and_cross_origin(fixture):
    client, _, root = fixture
    with m.PICKER_LOCK:
        assert client.post("/api/folder-picker", json={"root": str(root)}).status_code == 409
    assert (
        client.post(
            "/api/folder-picker",
            json={"root": str(root)},
            headers={"Origin": "https://example.com"},
        ).status_code
        == 403
    )


@pytest.mark.parametrize("fps", [0, -1, float("inf"), float("nan")])
def test_invalid_fps_rejected(fixture, fps):
    client, _, root = fixture
    path = root / "meta/info.json"
    info = json.loads(path.read_text())
    info["fps"] = fps
    path.write_text(json.dumps(info))
    result = client.post("/api/open", json={"root": str(root)})
    assert result.status_code == 400
    assert "fps" in result.json()["detail"]


@pytest.mark.parametrize("problem", ["no_camera", "empty_episodes", "zero_length"])
def test_unusable_datasets_rejected(fixture, problem):
    client, _, root = fixture
    if problem == "no_camera":
        path = root / "meta/info.json"
        info = json.loads(path.read_text())
        info["features"].pop("observation.images.head")
        path.write_text(json.dumps(info))
    else:
        for path in (root / "meta/episodes").rglob("*.parquet"):
            table = pq.read_table(path)
            if problem == "empty_episodes":
                table = table.slice(0, 0)
            else:
                rows = table.to_pylist()
                rows[0]["length"] = 0
                table = pa.Table.from_pylist(rows)
            pq.write_table(table, path)
    result = client.post("/api/open", json={"root": str(root)})
    assert result.status_code == 400


@pytest.mark.parametrize("problem", ["duplicate_frame", "nan_timestamp", "unordered_timestamp"])
def test_invalid_frame_data_returns_validation_error(fixture, problem):
    client, d, root = fixture
    path = root / "data/chunk-000/file-000.parquet"
    rows = pq.read_table(path).to_pylist()
    if problem == "duplicate_frame":
        rows[1]["frame_index"] = 0
    elif problem == "nan_timestamp":
        rows[1]["timestamp"] = float("nan")
    else:
        rows[1]["timestamp"] = rows[0]["timestamp"]
    pq.write_table(pa.Table.from_pylist(rows), path)
    result = client.get(f"/api/datasets/{d['id']}/episodes/7")
    assert result.status_code == 422


def test_annotation_snapshot_is_detached_and_bulk_loaded(fixture, monkeypatch):
    from contextlib import contextmanager

    client, d, _ = fixture
    assert save(client, d, 7, [seg("a", 0, 9, "draft")]).status_code == 200
    connections = []
    original_connect = m.connect

    @contextmanager
    def counted_connect():
        with original_connect() as connection:
            connections.append(connection)
            yield connection

    monkeypatch.setattr(m, "connect", counted_connect)
    dataset = m.DATASETS[d["id"]]
    snapshot = dataset.annotation_snapshot()
    assert len(connections) == 1
    assert snapshot[7]["revision"] == 1
    assert snapshot[42]["revision"] == 0
    snapshot[7]["segments"][0]["label"] = "changed snapshot"
    assert dataset.annotation(7)["segments"][0]["label"] == "draft"
    connections.clear()
    summary = dataset.summary()
    assert len(connections) == 1
    assert summary["episodes"][0]["segments"] == 1


def test_database_connection_closed_after_context(fixture):
    import sqlite3

    with m.connect() as connection:
        assert connection.execute("SELECT 1").fetchone()[0] == 1
    with pytest.raises(sqlite3.ProgrammingError):
        connection.execute("SELECT 1")


def add_standard_subtasks(root, values=None, names=("Reach", "Grasp", "Unused")):
    from backend.subtasks import write_subtasks

    write_subtasks(root, list(names))
    path = root / "meta/info.json"
    info = json.loads(path.read_text())
    info["features"]["subtask_index"] = {"dtype": "int64", "shape": [1], "names": None}
    path.write_text(json.dumps(info))
    for path in sorted((root / "data").rglob("*.parquet")):
        table = pq.read_table(path)
        indices = [
            values[row["frame_index"]] if values is not None else int(row["frame_index"] >= 4)
            for row in table.to_pylist()
        ]
        table = table.append_column("subtask_index", pa.array(indices, type=pa.int64()))
        # File row order is unrelated to the local frame order.
        table = table.take(list(reversed(range(len(table)))))
        pq.write_table(table, path)


def run_export(client, dataset, destination):
    response = client.post(
        f"/api/datasets/{dataset['id']}/export", json={"destination": str(destination)}
    )
    assert response.status_code == 200, response.text
    for _ in range(150):
        job = client.get("/api/jobs/" + response.json()["job"]).json()
        if job["state"] != "running":
            break
        time.sleep(0.02)
    return job


def test_standard_import_without_sidecar_and_stable_vocabulary(fixture, tmp_path):
    client, _, root = fixture
    add_standard_subtasks(root)
    response = client.post("/api/open", json={"root": str(root)})
    assert response.status_code == 200, response.text
    dataset = response.json()
    assert dataset["subtasks"] == ["Reach", "Grasp", "Unused"]
    assert dataset["annotationFormat"] == "lerobot-subtasks"
    ann = client.get(f"/api/datasets/{dataset['id']}/episodes/42").json()["annotation"]
    assert [(s["start"], s["end"], s["label"]) for s in ann["segments"]] == [
        (0, 3, "Reach"),
        (4, 9, "Grasp"),
    ]
    assert not ann["reviewed"]
    assert save(client, dataset, 42, [seg("new", 0, 9, "Release")]).status_code == 200
    destination = tmp_path / "standard"
    assert run_export(client, dataset, destination)["state"] == "done"
    vocabulary = pd.read_parquet(destination / "meta/subtasks.parquet")
    assert vocabulary.index.tolist() == ["Reach", "Grasp", "Unused", "Release"]
    # Reopening relies only on the documented LeRobot files.
    shutil.rmtree(destination / "meta/sharingai")
    reopened = m.Dataset(str(destination))
    assert reopened.annotations[42]["segments"][0]["label"] == "Release"
    assert reopened.annotations[7]["segments"][1]["label"] == "Grasp"


def test_unannotated_frames_remain_gaps_and_export_is_blocked(fixture, tmp_path):
    client, _, root = fixture
    add_standard_subtasks(root, [0, 0, -1, None, 1, 1, 0, 0, 0, 0])
    response = client.post("/api/open", json={"root": str(root)})
    assert response.status_code == 200, response.text
    dataset = response.json()
    assert any("-1" in warning for warning in dataset["warnings"])
    ann = client.get(f"/api/datasets/{dataset['id']}/episodes/7").json()["annotation"]
    assert [(s["start"], s["end"]) for s in ann["segments"]] == [(0, 1), (4, 5), (6, 9)]
    response = client.post(
        f"/api/datasets/{dataset['id']}/export", json={"destination": str(tmp_path / "gaps")}
    )
    assert response.status_code == 422
    assert "Episode 7" in response.json()["detail"]
    assert not (tmp_path / "gaps").exists()


@pytest.mark.parametrize(
    "problem",
    [
        "unknown_index",
        "negative_index",
        "missing_vocabulary",
        "duplicate_name",
        "unordered_indices",
        "missing_column",
        "mixed_shards",
        "float_indices",
    ],
)
def test_malformed_standard_subtasks_rejected(fixture, problem):
    client, _, root = fixture
    values = (
        [99] * 10
        if problem == "unknown_index"
        else [-2] * 10
        if problem == "negative_index"
        else None
    )
    add_standard_subtasks(root, values)
    vocabulary = root / "meta/subtasks.parquet"
    if problem == "missing_vocabulary":
        vocabulary.unlink()
    elif problem in ("duplicate_name", "unordered_indices"):
        pd.DataFrame(
            {
                "subtask_index": [0, 1] if problem == "duplicate_name" else [1, 0],
                "subtask": ["same", "same"] if problem == "duplicate_name" else ["one", "two"],
            }
        ).set_index("subtask").to_parquet(vocabulary)
    elif problem in ("missing_column", "mixed_shards", "float_indices"):
        for i, path in enumerate(sorted((root / "data").rglob("*.parquet"))):
            if problem == "mixed_shards" and i:
                continue
            table = pq.read_table(path)
            if problem == "float_indices":
                index = table.schema.get_field_index("subtask_index")
                table = table.set_column(
                    index, "subtask_index", table["subtask_index"].cast(pa.float64())
                )
            else:
                table = table.drop(["subtask_index"])
            pq.write_table(table, path)
    response = client.post("/api/open", json={"root": str(root)})
    assert response.status_code == 400, response.text
    assert "subtask" in response.json()["detail"]


def test_workspace_uses_only_current_annotation_storage(fixture):
    client, dataset, root = fixture
    with m.connect() as connection:
        tables = {
            row["name"]
            for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")
        }
    assert tables == {"annotations", "recent", "translations"}
    assert m.DB.name == "workspace.sqlite3"
    assert save(client, dataset, 7, [seg("new", 0, 9, "Current")]).status_code == 200
    with m.connect() as connection:
        row = connection.execute(
            "SELECT body,revision FROM annotations WHERE dataset=? AND episode=7", (dataset["id"],)
        ).fetchone()
    assert json.loads(row["body"]) == {"segments": [seg("new", 0, 9, "Current")], "reviewed": False}
    assert row["revision"] == 1
    reopened = client.post("/api/open", json={"root": str(root)})
    assert reopened.status_code == 200
    assert reopened.json()["episodes"][0]["segments"] == 1


def test_old_database_is_not_opened(fixture):
    import sqlite3

    client, dataset, root = fixture
    old = m.DB.with_name("projects.sqlite3")
    body = json.dumps(
        {"tracks": {"dense": [seg("old", 0, 9, "Old")], "sparse": []}, "reviewed": True}
    )
    with sqlite3.connect(old) as connection:
        for table in ("drafts", "subtask_drafts"):
            connection.execute(
                f"CREATE TABLE {table} (dataset TEXT, episode INTEGER, revision INTEGER, body TEXT, updated REAL)"
            )
            connection.execute(
                f"INSERT INTO {table} VALUES(?,?,?,?,?)", (dataset["id"], 7, 9, body, time.time())
            )
    before = old.read_bytes()
    response = client.post("/api/open", json={"root": str(root)})
    assert response.status_code == 200
    ann = client.get(f"/api/datasets/{dataset['id']}/episodes/7").json()["annotation"]
    assert ann == {"revision": 0, "segments": [], "reviewed": False}
    assert old.read_bytes() == before


@pytest.mark.parametrize("layer", ["dense", "sparse"])
def test_episode_annotation_arrays_are_rejected(fixture, layer):
    client, _, root = fixture
    path = next((root / "meta/episodes").rglob("*.parquet"))
    table = pq.read_table(path).append_column(f"{layer}_subtask_names", pa.array([["Old step"]]))
    pq.write_table(table, path)
    response = client.post("/api/open", json={"root": str(root)})
    assert response.status_code == 400
    assert "旧版双层" in response.json()["detail"]


@pytest.mark.parametrize(
    "filename",
    [
        "meta/tacstudio/annotations.json",
        "meta/tacstudio/export.json",
        "meta/temporal_proportions_dense.json",
        "meta/temporal_proportions_sparse.json",
    ],
)
def test_old_annotation_files_are_rejected(fixture, filename):
    client, _, root = fixture
    path = root / filename
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("{}")
    response = client.post("/api/open", json={"root": str(root)})
    assert response.status_code == 400
    assert "旧版标注文件" in response.json()["detail"]


@pytest.mark.parametrize(
    "problem", ["old_version", "old_tracks", "recovery_fields", "missing_version"]
)
def test_auxiliary_annotations_accept_only_current_schema(fixture, problem):
    client, _, root = fixture
    add_standard_subtasks(root)
    annotations = {
        str(ep): {
            "revision": 0,
            "segments": [seg("a", 0, 3, "Reach"), seg("b", 4, 9, "Grasp")],
            "reviewed": True,
        }
        for ep in (7, 42)
    }
    body = {
        "version": 3,
        "format": "lerobot-subtasks",
        "interval": "inclusive",
        "fps": 10,
        "episodes": annotations,
    }
    if problem == "old_version":
        body["version"] = 2
    elif problem == "old_tracks":
        annotations["7"] = {"revision": 0, "tracks": {"dense": [], "sparse": []}, "reviewed": False}
    elif problem == "recovery_fields":
        annotations["7"]["legacy_tracks"] = {"dense": [], "sparse": []}
    else:
        body.pop("version")
    path = root / "meta/sharingai/annotations.json"
    path.parent.mkdir(parents=True)
    path.write_text(json.dumps(body))
    response = client.post("/api/open", json={"root": str(root)})
    assert response.status_code == 400


def test_current_database_rejects_old_draft_shape(fixture):
    client, dataset, root = fixture
    with m.connect() as connection:
        connection.execute(
            "INSERT INTO annotations VALUES(?,?,?,?,?)",
            (
                dataset["id"],
                7,
                1,
                json.dumps({"tracks": {"dense": [], "sparse": []}, "reviewed": False}),
                time.time(),
            ),
        )
    response = client.get(f"/api/datasets/{dataset['id']}/episodes/7")
    assert response.status_code == 422
    assert "单层子任务" in response.json()["detail"]


def test_frame_labels_override_obsolete_sidecar(fixture):
    client, _, root = fixture
    add_standard_subtasks(root)
    sidecar = root / "meta/sharingai/annotations.json"
    sidecar.parent.mkdir()
    sidecar.write_text(
        json.dumps(
            {
                "version": 3,
                "format": "lerobot-subtasks",
                "interval": "inclusive",
                "fps": 10,
                "episodes": {
                    str(ep): {
                        "revision": 0,
                        "segments": [seg("stale", 0, 9, "Obsolete")],
                        "reviewed": True,
                    }
                    for ep in (7, 42)
                },
            }
        )
    )
    reopened = m.Dataset(str(root))
    ann = reopened.annotations[7]
    assert ann["segments"][0]["label"] == "Reach"
    assert not ann["reviewed"]


def test_single_subtask_api_rejects_old_tracks(fixture):
    client, dataset, _ = fixture
    response = client.put(
        f"/api/datasets/{dataset['id']}/episodes/7/annotations",
        json={"revision": 0, "tracks": {"dense": [], "sparse": []}},
    )
    assert response.status_code == 422


def test_frame_writer_updates_huggingface_schema_and_crosses_batches(tmp_path):
    from backend.subtasks import write_frame_subtasks

    count = 65539
    table = pa.table(
        {
            "episode_index": [7] * count,
            "frame_index": range(count),
            "subtask_index": pa.array([0] * count, type=pa.int32()),
            "action": [[0.5]] * count,
        }
    )
    hf = {
        "info": {
            "features": {
                "action": {"_type": "Sequence", "feature": {"_type": "Value", "dtype": "float32"}},
                "subtask_index": {"_type": "Value", "dtype": "int32"},
            }
        }
    }
    table = table.replace_schema_metadata(
        {b"huggingface": json.dumps(hf).encode(), b"custom": b"preserved"}
    )
    source, target = tmp_path / "source.parquet", tmp_path / "target.parquet"
    pq.write_table(table, source)
    snapshot = {
        7: {"segments": [seg("one", 0, 65535, "First"), seg("two", 65536, count - 1, "Last")]}
    }
    write_frame_subtasks(source, target, snapshot, {"First": 2, "Last": 3})
    result = pq.read_table(target)
    assert result["subtask_index"].to_pylist() == [2] * 65536 + [3] * 3
    assert result.schema.field("subtask_index").type == pa.int64()
    assert result.schema.metadata[b"custom"] == b"preserved"
    assert (
        json.loads(result.schema.metadata[b"huggingface"])["info"]["features"]["subtask_index"][
            "dtype"
        ]
        == "int64"
    )


def test_adjacent_identical_labels_keep_editor_boundaries_and_translation(fixture, tmp_path):
    client, dataset, _ = fixture
    assert (
        save(
            client, dataset, 7, [seg("a", 0, 3, "Same"), seg("b", 4, 9, "Same")], reviewed=True
        ).status_code
        == 200
    )
    assert save(client, dataset, 42, [seg("c", 0, 9, "Other")]).status_code == 200
    destination = tmp_path / "same-labels"
    assert run_export(client, dataset, destination)["state"] == "done"
    restored = m.Dataset(str(destination)).annotations[7]
    assert restored["reviewed"]
    assert [(s["start"], s["end"], s["zh"]) for s in restored["segments"]] == [
        (0, 3, "测试"),
        (4, 9, "测试"),
    ]
    shutil.rmtree(destination / "meta/sharingai")
    standard = m.Dataset(str(destination)).annotations[7]
    assert len(standard["segments"]) == 1
    assert standard["segments"][0]["end"] == 9


def test_pandas_frame_metadata_stays_readable_when_subtask_column_is_added(tmp_path):
    from backend.subtasks import write_frame_subtasks

    source, target = tmp_path / "source.parquet", tmp_path / "target.parquet"
    pd.DataFrame({"episode_index": [7, 7], "frame_index": [0, 1], "action": [0.2, 0.5]}).to_parquet(
        source, index=False
    )
    write_frame_subtasks(
        source, target, {7: {"segments": [seg("one", 0, 1, "Reach")]}}, {"Reach": 0}
    )
    restored = pd.read_parquet(target)
    assert restored["subtask_index"].dtype == "int64"
    assert restored["action"].tolist() == [0.2, 0.5]
    metadata = json.loads(pq.read_schema(target).metadata[b"pandas"])
    assert any(column["field_name"] == "subtask_index" for column in metadata["columns"])
