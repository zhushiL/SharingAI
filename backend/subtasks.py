"""LeRobot subtask vocabulary and frame-level Parquet interchange."""

import json
from bisect import bisect_right

import pandas as pd
import pyarrow as pa
import pyarrow.parquet as pq

SUBTASK_FEATURE = {"dtype": "int64", "shape": [1], "names": None}


def load_subtasks(root):
    path = root / "meta/subtasks.parquet"
    if not path.is_file():
        return []
    frame = pd.read_parquet(path)
    if frame.index.name != "subtask" or "subtask_index" not in frame.columns:
        raise ValueError("meta/subtasks.parquet 需要 subtask 名称索引和 subtask_index 列")
    if not pd.api.types.is_integer_dtype(frame["subtask_index"].dtype):
        raise ValueError("subtask_index 必须为整数")
    names = frame.index.tolist()
    if any(not isinstance(name, str) or not name.strip() for name in names):
        raise ValueError("子任务名称必须为非空字符串")
    if len(set(names)) != len(names):
        raise ValueError("meta/subtasks.parquet 包含重复名称")
    if frame["subtask_index"].tolist() != list(range(len(frame))):
        raise ValueError("subtask_index 必须按行从 0 开始连续且无重复")
    return names


def write_subtasks(root, names):
    pd.DataFrame(
        {"subtask_index": pd.Series(range(len(names)), dtype="int64"), "subtask": names}
    ).set_index("subtask").to_parquet(root / "meta/subtasks.parquet", compression="snappy")


def segments_from_frames(table, names, ep, length):
    table = table.sort_by("frame_index")
    if table["frame_index"].to_pylist() != list(range(length)):
        raise ValueError(f"Episode {ep} 的帧号必须从 0 开始连续且与 length 一致")
    segments = []
    missing = False
    for f, index in enumerate(table["subtask_index"].to_pylist()):
        if index is None or index == -1:
            missing = True
            continue
        if type(index) is not int or not 0 <= index < len(names):
            raise ValueError(f"Episode {ep} 帧 {f} 的 subtask_index 不在词表中: {index}")
        label = names[index]
        if segments and segments[-1]["label"] == label and segments[-1]["end"] == f - 1:
            segments[-1]["end"] = f
        else:
            segments.append(
                {"id": f"subtask-{ep}-{f}", "start": f, "end": f, "label": label, "zh": ""}
            )
    return segments, missing


def subtask_metadata(schema):
    """Declare the int64 subtask column in embedded Pandas/HF schemas."""
    metadata = dict(schema.metadata or {})
    if b"huggingface" in metadata:
        hf = json.loads(metadata[b"huggingface"])
        hf.setdefault("info", {}).setdefault("features", {})["subtask_index"] = {
            "dtype": "int64",
            "_type": "Value",
        }
        metadata[b"huggingface"] = json.dumps(hf).encode()
    if b"pandas" in metadata:
        pandas = json.loads(metadata[b"pandas"])
        pandas["columns"] = [
            column for column in pandas["columns"] if column["field_name"] != "subtask_index"
        ]
        pandas["columns"].append(
            {
                "name": "subtask_index",
                "field_name": "subtask_index",
                "pandas_type": "int64",
                "numpy_type": "int64",
                "metadata": None,
            }
        )
        metadata[b"pandas"] = json.dumps(pandas).encode()
    return schema.with_metadata(metadata)


def write_frame_subtasks(source, target, snapshot, mapping):
    """Match episode and local frame, independent of shard/row order or global indices."""
    lookups = {}
    for ep, ann in snapshot.items():
        segments = sorted(ann["segments"], key=lambda s: s["start"])
        lookups[ep] = ([s["start"] for s in segments], segments)
    with pq.ParquetFile(source) as parquet:
        schema = parquet.schema_arrow
        idx = schema.get_field_index("subtask_index")
        if idx < 0:
            schema = schema.append(pa.field("subtask_index", pa.int64()))
        else:
            schema = schema.set(idx, pa.field("subtask_index", pa.int64()))
        schema = subtask_metadata(schema)
        with pq.ParquetWriter(target, schema, compression="snappy") as writer:
            for batch in parquet.iter_batches(batch_size=65536):
                table = pa.Table.from_batches([batch])
                values = []
                for ep, f in zip(
                    table["episode_index"].to_pylist(), table["frame_index"].to_pylist()
                ):
                    if ep not in lookups or type(f) is not int:
                        raise ValueError("逐帧数据包含未知 episode 或无效 frame_index")
                    starts, segments = lookups[ep]
                    position = bisect_right(starts, f) - 1
                    if position < 0 or f > segments[position]["end"]:
                        raise ValueError(f"Episode {ep} 的帧 {f} 尚未标注")
                    values.append(mapping[segments[position]["label"]])
                array = pa.array(values, type=pa.int64())
                table = (
                    table.append_column("subtask_index", array)
                    if idx < 0
                    else table.set_column(idx, "subtask_index", array)
                )
                writer.write_table(table.cast(schema))
