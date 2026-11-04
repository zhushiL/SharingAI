"""Local LeRobot v3 viewer, frame-based editor and lossless dataset exporter."""

from __future__ import annotations

import asyncio
import hashlib
import io
import json
import math
import os
import shutil
import signal
import sqlite3
import threading
import time
import uuid
import zipfile
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager, contextmanager, suppress
from functools import lru_cache
from pathlib import Path
from typing import Literal
from urllib.parse import urlparse
from urllib.request import urlopen

import av
import pyarrow as pa
import pyarrow.dataset as pads
import pyarrow.parquet as pq
from fastapi import FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from starlette.middleware.trustedhost import TrustedHostMiddleware

from .annotations import (
    ANNOTATION_FORMAT,
    ANNOTATION_VERSION,
    canonical_segments,
    coverage,
    validate_segments,
)
from .browser_lifetime import BrowserLifetime
from .folder_picker import PICKER_LOCK, choose_folder
from .subtasks import (
    SUBTASK_FEATURE,
    load_subtasks,
    segments_from_frames,
    write_frame_subtasks,
    write_subtasks,
)

BASE = Path(__file__).resolve().parents[1]
LOCAL = Path(os.getenv("SHARINGAI_HOME", str(BASE / ".local"))).expanduser().resolve()
LOCAL.mkdir(parents=True, exist_ok=True)
MODEL_DIR = Path(os.getenv("SHARINGAI_MODELS", str(LOCAL / "models"))).expanduser().resolve()
DEFAULT_ROOT = os.getenv("SHARINGAI_DATASET", "")
DB = LOCAL / "workspace.sqlite3"
DB_LOCK = threading.RLock()
POOL = ThreadPoolExecutor(max_workers=2)
DATASETS: dict[str, "Dataset"] = {}
JOBS: dict[str, dict] = {}
MODEL_STATE = {"state": "idle", "message": "首次使用下载免费离线模型，之后无需联网"}
MODEL_LOCK = threading.Lock()
TRANSLATOR = None


@contextmanager
def connect():
    conn = sqlite3.connect(DB, timeout=30)
    conn.row_factory = sqlite3.Row
    try:
        with conn:
            yield conn
    finally:
        conn.close()


def initialize_database():
    with connect() as conn:
        conn.execute(
            "CREATE TABLE IF NOT EXISTS annotations (dataset TEXT, episode INTEGER, revision INTEGER, body TEXT, updated REAL, PRIMARY KEY(dataset,episode))"
        )
        conn.execute("CREATE TABLE IF NOT EXISTS recent (root TEXT PRIMARY KEY, updated REAL)")
        conn.execute(
            "CREATE TABLE IF NOT EXISTS translations (source TEXT PRIMARY KEY, target TEXT)"
        )


initialize_database()


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.browser_lifetime = BrowserLifetime()
    auto_stop = os.getenv("SHARINGAI_AUTO_STOP") == "1"
    watcher = None
    if auto_stop:
        watcher = asyncio.create_task(
            app.state.browser_lifetime.watch(lambda: os.kill(os.getpid(), signal.SIGTERM))
        )
    try:
        yield
    finally:
        if watcher:
            watcher.cancel()
            with suppress(asyncio.CancelledError):
                await watcher
        if auto_stop:
            record = LOCAL / "server.json"
            with suppress(OSError, ValueError, TypeError):
                info = json.loads(record.read_text())
                if info.get("pid") == os.getpid() and info.get("root") == str(BASE):
                    record.unlink(missing_ok=True)


app = FastAPI(title="SharingAI", version="0.2.0", lifespan=lifespan)
app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost", "testserver"])


@app.middleware("http")
async def local_only(request: Request, call_next):
    origin = request.headers.get("origin")
    if origin and urlparse(origin).netloc != request.headers.get("host"):
        return JSONResponse({"detail": "仅允许同源本地请求"}, status_code=403)
    if request.headers.get("sec-fetch-site") == "cross-site":
        return JSONResponse({"detail": "拒绝跨站请求"}, status_code=403)
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "same-origin"
    return response


class RootBody(BaseModel):
    root: str


class FolderPickerBody(RootBody):
    purpose: Literal["open", "export"] = "open"


class Segment(BaseModel):
    model_config = {"extra": "forbid"}
    id: str = Field(min_length=1, max_length=120)
    start: int = Field(strict=True, ge=0)
    end: int = Field(strict=True, ge=0)
    label: str = Field(min_length=1, max_length=400)
    zh: str = Field(default="", max_length=1000)


class AnnotationBody(BaseModel):
    revision: int = Field(strict=True, ge=0)
    model_config = {"extra": "forbid"}
    segments: list[Segment]
    reviewed: bool = Field(default=False, strict=True)


class AnnotationFile(BaseModel):
    model_config = {"extra": "forbid"}
    version: Literal[ANNOTATION_VERSION]
    format: Literal[ANNOTATION_FORMAT]
    interval: Literal["inclusive"]
    fps: float = Field(gt=0, allow_inf_nan=False)
    episodes: dict[int, AnnotationBody]


class ExportBody(BaseModel):
    destination: str
    model_config = {"extra": "forbid"}


class TranslationBody(BaseModel):
    text: str = Field(min_length=1, max_length=1000)


def checked_file(root: Path, relative: str) -> Path:
    path = (root / relative).resolve()
    if not path.is_relative_to(root):
        raise ValueError("元数据文件路径超出数据集目录")
    return path


class Dataset:
    def __init__(self, root: str):
        self.root = Path(root).expanduser().resolve()
        if not (self.root / "meta/info.json").is_file():
            raise ValueError("此文件夹没有 meta/info.json，请选择 LeRobot 数据集根目录")
        self.info = json.loads((self.root / "meta/info.json").read_text())
        if not str(self.info.get("codebase_version", "")).startswith("v3"):
            raise ValueError("当前版本支持 LeRobot v3 数据集")
        unsupported = [self.root / "meta/tacstudio"]
        unsupported.extend((self.root / "meta").glob("temporal_proportions_*.json"))
        if any(path.exists() for path in unsupported):
            raise ValueError("仅支持 LeRobot 通用子任务结构，数据集中存在旧版标注文件")
        self.id = hashlib.sha256(str(self.root).encode()).hexdigest()[:20]
        self.fps = float(self.info["fps"])
        if not math.isfinite(self.fps) or self.fps <= 0:
            raise ValueError("fps 必须是大于 0 的有限数值")
        self.cameras = [k for k, v in self.info["features"].items() if v.get("dtype") == "video"]
        if not self.cameras:
            raise ValueError("数据集必须包含至少一个 video 相机特征")
        self.default_camera = next(
            (k for k in self.cameras if any(x in k.lower() for x in ("head", "top", "front"))),
            next(
                (k for k in self.cameras if "left_wrist" in k),
                self.cameras[0] if self.cameras else "",
            ),
        )
        self.files = sorted((self.root / "meta/episodes").rglob("*.parquet"))
        if not self.files:
            raise ValueError("缺少 meta/episodes/*.parquet")
        self.episodes = {}
        self.annotations = {}
        self.warnings = []
        self.subtasks = load_subtasks(self.root)
        for path in self.files:
            schema = pq.read_schema(path)
            if any(name.startswith(("dense_subtask_", "sparse_subtask_")) for name in schema.names):
                raise ValueError("仅支持 LeRobot 通用子任务结构，不支持旧版双层子任务列")
            cols = [k for k in schema.names if not k.startswith("stats/")]
            for row in pq.read_table(path, columns=cols).to_pylist():
                ep = int(row["episode_index"])
                if row["length"] <= 0:
                    raise ValueError(f"Episode {ep} 的 length 必须大于 0")
                if ep in self.episodes:
                    raise ValueError(f"重复 episode_index: {ep}")
                self.episodes[ep] = row
                self.annotations[ep] = {"segments": [], "reviewed": False, "revision": 0}
        if not self.episodes:
            raise ValueError("数据集中没有 episode")
        self.frames_ds = pads.dataset(
            str(self.root / "data"), format="parquet", exclude_invalid_files=True
        )
        index_columns = [
            "subtask_index" in pq.read_schema(path).names
            for path in (self.root / "data").rglob("*.parquet")
        ]
        if any(index_columns) and not all(index_columns):
            raise ValueError("逐帧数据各分片的 subtask_index 列不一致")
        has_indices = "subtask_index" in self.frames_ds.schema.names
        if "subtask_index" in self.info["features"] and not has_indices:
            raise ValueError("info.json 声明了 subtask_index，但逐帧数据缺少此列")
        if has_indices:
            if not self.subtasks:
                raise ValueError("逐帧 subtask_index 缺少有效的 meta/subtasks.parquet 词表")
            if not pa.types.is_integer(self.frames_ds.schema.field("subtask_index").type):
                raise ValueError("逐帧 subtask_index 必须为整数类型")
            for ep, row in self.episodes.items():
                table = self.frames_ds.to_table(
                    columns=["frame_index", "subtask_index"],
                    filter=pads.field("episode_index") == ep,
                )
                segments, missing = segments_from_frames(table, self.subtasks, ep, row["length"])
                self.annotations[ep]["segments"] = segments
                if missing:
                    self.warnings.append(
                        "检测到未标注的 subtask_index（-1 或 null），已显示为空白；导出前需补齐。"
                    )
        sidecar = self.root / "meta/sharingai/annotations.json"
        if sidecar.is_file():
            extras = AnnotationFile.model_validate_json(sidecar.read_text())
            if not has_indices or extras.fps != self.fps:
                raise ValueError("辅助标注需要一致的标准逐帧子任务数据与 fps")
            if set(extras.episodes) != set(self.episodes):
                raise ValueError("辅助标注的 episode 列表与数据集不一致")
            for ep, annotation in extras.episodes.items():
                extra = annotation.model_dump()
                validate_segments(extra["segments"], self.episodes[ep]["length"], extra["reviewed"])
                # The sidecar preserves editor boundaries only when frame labels agree.
                if canonical_segments(extra["segments"]) == canonical_segments(
                    self.annotations[ep]["segments"]
                ):
                    self.annotations[ep] = {**extra, "revision": 0}
                else:
                    self.warnings.append(f"Episode {ep} 的辅助标注与逐帧标签不一致，已使用逐帧标签")

    def _draft(self, row):
        try:
            annotation = AnnotationBody.model_validate(
                {**json.loads(row["body"]), "revision": row["revision"]}
            )
            body = annotation.model_dump()
            validate_segments(
                body["segments"], self.episodes[row["episode"]]["length"], body["reviewed"]
            )
        except (ValueError, TypeError) as error:
            raise HTTPException(422, "草稿结构无效，仅接受当前版本的单层子任务标注") from error
        return body

    def annotation(self, ep):
        if ep not in self.episodes:
            raise HTTPException(404, "找不到该 episode")
        with connect() as conn:
            row = conn.execute(
                "SELECT episode,revision,body FROM annotations WHERE dataset=? AND episode=?",
                (self.id, ep),
            ).fetchone()
        if row:
            return self._draft(row)
        return json.loads(json.dumps(self.annotations[ep]))

    def annotation_snapshot(self):
        """Load and detach the current annotation drafts in one query."""
        snapshot = {int(ep): ann for ep, ann in json.loads(json.dumps(self.annotations)).items()}
        with connect() as conn:
            rows = conn.execute(
                "SELECT episode,revision,body FROM annotations WHERE dataset=?", (self.id,)
            ).fetchall()
        for row in rows:
            if row["episode"] in snapshot:
                snapshot[row["episode"]] = self._draft(row)
        return snapshot

    @lru_cache(maxsize=12)
    def timestamps(self, ep):
        table = self.frames_ds.to_table(
            columns=["frame_index", "timestamp"], filter=pads.field("episode_index") == ep
        ).sort_by("frame_index")
        timestamps = [float(t) for t in table["timestamp"].to_pylist()]
        length = self.episodes[ep]["length"]
        if table["frame_index"].to_pylist() != list(range(length)):
            raise ValueError("episode 帧号必须从 0 开始连续且无重复，并与 length 一致")
        if any(not math.isfinite(t) or t < 0 for t in timestamps) or any(
            b <= a for a, b in zip(timestamps, timestamps[1:])
        ):
            raise ValueError("episode timestamp 必须是非负、有限且严格递增的秒数")
        return timestamps

    def video(self, ep, camera):
        if ep not in self.episodes or camera not in self.cameras:
            raise HTTPException(404, "相机或 episode 不存在")
        row = self.episodes[ep]
        prefix = f"videos/{camera}"
        relative = self.info["video_path"].format(
            video_key=camera,
            chunk_index=int(row[f"{prefix}/chunk_index"]),
            file_index=int(row[f"{prefix}/file_index"]),
        )
        path = checked_file(self.root, relative)
        if not path.is_file():
            raise HTTPException(404, "视频文件不存在")
        return path, float(row[f"{prefix}/from_timestamp"]), float(row[f"{prefix}/to_timestamp"])

    def summary(self):
        episodes = []
        annotations = self.annotation_snapshot()
        for ep, row in sorted(self.episodes.items()):
            ann = annotations[ep]
            segments = ann["segments"]
            episodes.append(
                {
                    "id": ep,
                    "length": row["length"],
                    "duration": row["length"] / self.fps,
                    "segments": len(segments),
                    "reviewed": ann["reviewed"],
                    "covered": coverage(segments, row["length"]),
                    "task": "; ".join(row.get("tasks", [])),
                }
            )
        return {
            "id": self.id,
            "name": self.root.name,
            "root": str(self.root),
            "fps": self.fps,
            "frames": sum(e["length"] for e in episodes),
            "cameras": self.cameras,
            "defaultCamera": self.default_camera,
            "episodes": episodes,
            "warnings": list(dict.fromkeys(self.warnings)),
            "version": self.info["codebase_version"],
            "subtasks": self.subtasks,
            "annotationFormat": ANNOTATION_FORMAT,
        }


def ds(dataset_id):
    if dataset_id not in DATASETS:
        raise HTTPException(404, "请重新打开数据集")
    return DATASETS[dataset_id]


@app.get("/api/health")
def health():
    return {
        "app": "SharingAI",
        "root": str(BASE),
        "version": app.version,
        "annotationFormat": ANNOTATION_FORMAT,
        "annotationVersion": ANNOTATION_VERSION,
    }


@app.websocket("/api/browser")
async def browser_connection(socket: WebSocket):
    # HTTP middleware does not run for WebSockets. Check Origin here as well.
    origin = socket.headers.get("origin")
    if (
        not origin
        or urlparse(origin).netloc != socket.headers.get("host")
        or socket.headers.get("sec-fetch-site") == "cross-site"
    ):
        await socket.close(code=1008)
        return
    await socket.accept()
    lifetime = socket.app.state.browser_lifetime
    lifetime.connected()
    try:
        while True:
            await socket.receive_text()
    except WebSocketDisconnect:
        pass
    finally:
        lifetime.disconnected()


@app.get("/api/bootstrap")
def bootstrap():
    with connect() as c:
        recent = [
            r["root"] for r in c.execute("SELECT root FROM recent ORDER BY updated DESC LIMIT 8")
        ]
    return {
        "suggestedRoot": DEFAULT_ROOT if DEFAULT_ROOT and Path(DEFAULT_ROOT).is_dir() else "",
        "recent": recent,
        "translator": translation_status(),
    }


@app.get("/api/browse")
def browse(path: str = ""):
    root = Path(path or Path.home() / "Downloads").expanduser().resolve()
    if not root.is_dir():
        raise HTTPException(400, "文件夹不存在")
    try:
        children = [
            {"name": p.name, "path": str(p), "dataset": (p / "meta/info.json").is_file()}
            for p in sorted(root.iterdir(), key=lambda p: p.name.lower())
            if p.is_dir() and not p.name.startswith(".")
        ]
        return {
            "path": str(root),
            "parent": str(root.parent),
            "children": children,
            "dataset": (root / "meta/info.json").is_file(),
        }
    except PermissionError:
        raise HTTPException(403, "没有权限读取此文件夹")


@app.post("/api/folder-picker")
def folder_picker(body: FolderPickerBody):
    initial = Path(body.root or Path.home() / "Downloads").expanduser().resolve()
    while not initial.is_dir() and initial != initial.parent:
        initial = initial.parent
    if not PICKER_LOCK.acquire(blocking=False):
        raise HTTPException(409, "系统文件夹选择器已经打开，请先完成或取消选择")
    try:
        selected = choose_folder(str(initial), BASE, body.purpose)
        if not selected:
            return {"cancelled": True}
        path = Path(selected).expanduser().resolve()
        if not path.is_dir():
            raise HTTPException(400, "选中的文件夹不存在")
        return {"cancelled": False, "path": str(path)}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(500, str(e))
    finally:
        PICKER_LOCK.release()


@app.post("/api/open")
def open_dataset(body: RootBody):
    try:
        dataset = Dataset(body.root)
    except Exception as e:
        raise HTTPException(400, str(e))
    try:
        summary = dataset.summary()
    except Exception as e:
        raise HTTPException(400, str(e))
    DATASETS[dataset.id] = dataset
    with connect() as c:
        c.execute("INSERT OR REPLACE INTO recent VALUES(?,?)", (str(dataset.root), time.time()))
    return summary


@app.get("/api/datasets/{dataset_id}/episodes/{ep}")
def episode(dataset_id: str, ep: int):
    dataset = ds(dataset_id)
    if ep not in dataset.episodes:
        raise HTTPException(404, "Episode 不存在")
    videos = {}
    for key in dataset.cameras:
        _, start, end = dataset.video(ep, key)
        videos[key] = {
            "start": start,
            "end": end,
            "url": f"/api/datasets/{dataset_id}/episodes/{ep}/video?camera={key}",
        }
    try:
        timestamps = dataset.timestamps(ep)
    except (ValueError, TypeError) as e:
        raise HTTPException(422, str(e))
    return {
        "annotation": dataset.annotation(ep),
        "timestamps": timestamps,
        "videos": videos,
        "length": dataset.episodes[ep]["length"],
    }


@app.put("/api/datasets/{dataset_id}/episodes/{ep}/annotations")
def save(dataset_id: str, ep: int, body: AnnotationBody):
    dataset = ds(dataset_id)
    if ep not in dataset.episodes:
        raise HTTPException(404, "Episode 不存在")
    value = body.model_dump()
    value.pop("revision")
    value["segments"].sort(key=lambda x: x["start"])
    for segment in value["segments"]:
        segment["label"] = segment["label"].strip()
    try:
        validate_segments(value["segments"], dataset.episodes[ep]["length"], body.reviewed)
    except ValueError as e:
        raise HTTPException(422, str(e))
    with DB_LOCK, connect() as c:
        current = dataset.annotation(ep)["revision"]
        if current != body.revision:
            raise HTTPException(409, "此 episode 已在另一个窗口更新，请重新打开后再编辑")
        revision = current + 1
        c.execute(
            "INSERT OR REPLACE INTO annotations VALUES(?,?,?,?,?)",
            (dataset_id, ep, revision, json.dumps(value, ensure_ascii=False), time.time()),
        )
    return {"revision": revision, "savedAt": time.time()}


@app.get("/api/datasets/{dataset_id}/episodes/{ep}/video")
def video(dataset_id: str, ep: int, camera: str):
    path, _, _ = ds(dataset_id).video(ep, camera)
    return FileResponse(
        path, media_type="video/mp4", headers={"Cache-Control": "private, max-age=3600"}
    )


@lru_cache(maxsize=128)
def extract_frame(path: str, timestamp: float):
    with av.open(path) as container:
        stream = container.streams.video[0]
        container.seek(
            max(0, int(timestamp / stream.time_base)), stream=stream, backward=True, any_frame=False
        )
        closest = None
        distance = float("inf")
        for frame in container.decode(stream):
            if frame.time is None:
                continue
            d = abs(float(frame.time) - timestamp)
            if d < distance:
                closest = frame
                distance = d
            if frame.time >= timestamp:
                break
        if closest is None:
            raise ValueError("未能解码此视频帧")
        im = closest.to_image()
        im.thumbnail((1280, 960))
        output = io.BytesIO()
        im.save(output, format="JPEG", quality=88)
        return output.getvalue()


@app.get("/api/datasets/{dataset_id}/episodes/{ep}/frame")
def frame(dataset_id: str, ep: int, camera: str, frame: int = 0):
    dataset = ds(dataset_id)
    if ep not in dataset.episodes or not 0 <= frame < dataset.episodes[ep]["length"]:
        raise HTTPException(422, "帧号超出范围")
    path, start, _ = dataset.video(ep, camera)
    try:
        image = extract_frame(str(path), start + dataset.timestamps(ep)[frame])
    except Exception as e:
        raise HTTPException(500, str(e))
    return Response(
        image, media_type="image/jpeg", headers={"Cache-Control": "private, max-age=3600"}
    )


@app.get("/api/datasets/{dataset_id}/episodes/{ep}/signals")
def signals(dataset_id: str, ep: int):
    dataset = ds(dataset_id)
    if ep not in dataset.episodes:
        raise HTTPException(404, "Episode 不存在")
    cols = [
        c
        for c in ("frame_index", "action", "observation.state")
        if c in dataset.frames_ds.schema.names
    ]
    rows = (
        dataset.frames_ds.to_table(columns=cols, filter=pads.field("episode_index") == ep)
        .sort_by("frame_index")
        .to_pylist()
    )
    step = max(1, math.ceil(len(rows) / 450))
    return {
        "rows": rows[::step],
        "features": {k: dataset.info["features"][k] for k in cols if k in dataset.info["features"]},
    }


def export_dataset(dataset: Dataset, body: ExportBody, job_id: str, snapshot: dict):
    job = JOBS[job_id]
    dest = Path(body.destination).expanduser().resolve()
    staging = dest.parent / f".{dest.name}.sharingai-{job_id}.tmp"
    try:
        staging.mkdir()
        files = [
            p
            for p in dataset.root.rglob("*")
            if p.is_file() and ".git" not in p.parts and p.name != ".DS_Store"
        ]
        total = sum(p.stat().st_size for p in files)
        copied = 0
        for file in files:
            if not file.resolve().is_relative_to(dataset.root):
                raise ValueError("数据集中包含指向目录外的符号链接")
            target = staging / file.relative_to(dataset.root)
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(file, target)
            copied += file.stat().st_size
            job.update(
                progress=round(copied / max(total, 1) * 88),
                message=f"复制原始数据 · {copied / 1e6:.0f} / {total / 1e6:.0f} MB",
            )
        # Retain existing vocabulary row positions, append new names deterministically.
        names = list(dataset.subtasks)
        mapping = {name: index for index, name in enumerate(names)}
        for ep, ann in sorted(snapshot.items()):
            dataset.timestamps(ep)  # Validate actual frames, including unannotated input datasets.
            for segment in ann["segments"]:
                if segment["label"] not in mapping:
                    mapping[segment["label"]] = len(names)
                    names.append(segment["label"])
        write_subtasks(staging, names)
        data_files = sorted((dataset.root / "data").rglob("*.parquet"))
        for i, file in enumerate(data_files):
            write_frame_subtasks(file, staging / file.relative_to(dataset.root), snapshot, mapping)
            job.update(
                progress=88 + round(10 * (i + 1) / len(data_files)), message="写入逐帧子任务索引"
            )
        info = json.loads(json.dumps(dataset.info))
        info["features"]["subtask_index"] = SUBTASK_FEATURE
        (staging / "meta/info.json").write_text(json.dumps(info, ensure_ascii=False, indent=2))
        meta = staging / "meta/sharingai"
        meta.mkdir(parents=True, exist_ok=True)
        (meta / "annotations.json").write_text(
            json.dumps(
                {
                    "version": ANNOTATION_VERSION,
                    "format": ANNOTATION_FORMAT,
                    "interval": "inclusive",
                    "fps": dataset.fps,
                    "episodes": snapshot,
                },
                ensure_ascii=False,
                indent=2,
            )
        )
        (meta / "export.json").write_text(
            json.dumps(
                {
                    "application": "SharingAI",
                    "version": app.version,
                    "timestamp": time.time(),
                    "format": ANNOTATION_FORMAT,
                    "annotated_episodes": sum(bool(a["segments"]) for a in snapshot.values()),
                    "total_episodes": len(snapshot),
                    "total_subtasks": len(names),
                },
                indent=2,
            )
        )
        if dest.exists():
            raise ValueError("目标文件夹在导出过程中已被创建，请更换目录")
        staging.rename(dest)
        job.update(state="done", progress=100, message="完整数据集已导出", destination=str(dest))
    except Exception as e:
        job.update(state="error", message=str(e))
        if staging.exists():
            shutil.rmtree(staging)


@app.post("/api/datasets/{dataset_id}/export")
def export(dataset_id: str, body: ExportBody):
    dataset = ds(dataset_id)
    dest = Path(body.destination).expanduser().resolve()
    if (
        dest == dataset.root
        or dest.is_relative_to(dataset.root)
        or dataset.root.is_relative_to(dest)
    ):
        raise HTTPException(422, "导出路径必须在原始数据集之外，且不能是其父目录")
    if dest.exists():
        raise HTTPException(422, "目标文件夹已存在，请使用新的文件夹名称")
    if not dest.parent.is_dir():
        raise HTTPException(422, "目标文件夹的父目录不存在")
    snapshot = dataset.annotation_snapshot()
    try:
        for ep, ann in snapshot.items():
            validate_segments(ann["segments"], dataset.episodes[ep]["length"])
            if coverage(ann["segments"], dataset.episodes[ep]["length"]) != 1:
                raise ValueError(f"Episode {ep} 的子任务尚未完整覆盖，请补齐后导出")
    except ValueError as e:
        raise HTTPException(422, str(e))
    job_id = uuid.uuid4().hex
    JOBS[job_id] = {"state": "running", "progress": 0, "message": "准备完整数据集副本"}
    POOL.submit(export_dataset, dataset, body, job_id, snapshot)
    return {"job": job_id}


@app.get("/api/jobs/{job_id}")
def job(job_id: str):
    if job_id not in JOBS:
        raise HTTPException(404, "任务不存在")
    return JOBS[job_id]


def model_path():
    if not MODEL_DIR.exists():
        return None
    return next(
        (
            p.parent
            for p in MODEL_DIR.rglob("metadata.json")
            if (p.parent / "model").is_dir() and (p.parent / "sentencepiece.model").is_file()
        ),
        None,
    )


def translation_status():
    status = dict(MODEL_STATE)
    if model_path():
        status.update(state="ready", message="Argos 中文 → 英文 · 本地运行")
    return status


def install_model():
    with MODEL_LOCK:
        if model_path():
            return
        MODEL_STATE.update(state="downloading", message="正在下载免费中文 → 英文模型…")
        try:
            MODEL_DIR.mkdir(parents=True, exist_ok=True)
            with urlopen(
                "https://raw.githubusercontent.com/argosopentech/argospm-index/main/index.json",
                timeout=45,
            ) as r:
                packages = json.load(r)
            package = next(
                p
                for p in reversed(packages)
                if p.get("from_code") == "zh" and p.get("to_code") == "en"
            )
            archive = MODEL_DIR / "download.argosmodel"
            with urlopen(package["links"][0], timeout=90) as r, archive.open("wb") as out:
                shutil.copyfileobj(r, out)
            with zipfile.ZipFile(archive) as z:
                for name in z.namelist():
                    checked_file(MODEL_DIR.resolve(), name)
                z.extractall(MODEL_DIR)
            archive.unlink()
            if not model_path():
                raise ValueError("下载的模型缺少必要文件")
            MODEL_STATE.update(state="ready", message="离线模型已就绪")
        except Exception as e:
            MODEL_STATE.update(state="error", message=f"模型下载失败：{e}。请检查网络后重试。")


@app.get("/api/translation/status")
def translate_status():
    return translation_status()


@app.post("/api/translation/install")
def translate_install():
    if not model_path() and MODEL_STATE["state"] != "downloading":
        MODEL_STATE.update(state="downloading", message="准备下载模型…")
        POOL.submit(install_model)
    return translation_status()


@app.post("/api/translate")
def translate(body: TranslationBody):
    global TRANSLATOR
    text = body.text.strip()
    if not text:
        raise HTTPException(422, "请输入中文")
    glossary = json.loads((BASE / "backend/translation_glossary.json").read_text())
    exact = glossary.get("phrases", {}).get(text.rstrip("。.!！"))
    if exact:
        return {"text": exact, "engine": "本地常用句库"}
    with connect() as c:
        cached = c.execute("SELECT target FROM translations WHERE source=?", (text,)).fetchone()
    if cached:
        return {"text": cached["target"], "engine": "Argos · 本地缓存"}
    path = model_path()
    if not path:
        raise HTTPException(409, "请先下载免费离线模型")
    with MODEL_LOCK:
        try:
            if TRANSLATOR is None:
                import ctranslate2
                import sentencepiece

                processor = sentencepiece.SentencePieceProcessor(
                    model_file=str(path / "sentencepiece.model")
                )
                engine = ctranslate2.Translator(
                    str(path / "model"),
                    device="cpu",
                    compute_type="int8",
                    inter_threads=1,
                    intra_threads=4,
                )
                TRANSLATOR = (engine, processor)
            engine, processor = TRANSLATOR
            prepared = text
            for source, replacement in sorted(
                glossary.get("terms", {}).items(), key=lambda item: -len(item[0])
            ):
                prepared = prepared.replace(source, f" {replacement} ")
            result = engine.translate_batch(
                [processor.encode(prepared, out_type=str)],
                beam_size=4,
                max_decoding_length=256,
                replace_unknowns=True,
            )
            target = (
                processor.decode(result[0].hypotheses[0])
                .replace("▁", " ")
                .replace("_", " ")
                .strip()
            )
            target = " ".join(target.split())
        except Exception as e:
            raise HTTPException(500, f"本地翻译失败：{e}")
    with connect() as c:
        c.execute("INSERT OR REPLACE INTO translations VALUES(?,?)", (text, target))
    return {"text": target, "engine": "Argos · 本地离线"}


DIST = BASE / "frontend/dist"
if DIST.exists():
    app.mount("/", StaticFiles(directory=DIST, html=True), name="frontend")
