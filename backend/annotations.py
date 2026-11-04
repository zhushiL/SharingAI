"""Inclusive episode-local intervals for the single subtask annotation format."""

ANNOTATION_FORMAT = "lerobot-subtasks"
ANNOTATION_VERSION = 3


def coverage(segments, length):
    return sum(s["end"] - s["start"] + 1 for s in segments) / length if length else 0


def validate_segments(segments, length, reviewed=False):
    end = -1
    seen = set()
    for s in sorted(segments, key=lambda x: x["start"]):
        if type(s["start"]) is not int or type(s["end"]) is not int:
            raise ValueError("帧号必须是整数")
        if not s["label"].strip():
            raise ValueError("子任务名称不能为空")
        if s["start"] < 0 or s["end"] < s["start"] or s["end"] >= length:
            raise ValueError("时间区间超出 episode 帧范围")
        if s["start"] <= end:
            raise ValueError("子任务不能重叠")
        if s["id"] in seen:
            raise ValueError("片段 ID 重复")
        seen.add(s["id"])
        end = s["end"]
    if reviewed and coverage(segments, length) != 1:
        raise ValueError("已完成的标注必须覆盖整条 episode，请补齐灰色空白区间")


def canonical_segments(segments):
    """Compare frame labels while allowing adjacent pieces with the same label."""
    runs = []
    for segment in sorted(segments, key=lambda s: s["start"]):
        start, end, label = segment["start"], segment["end"], segment["label"]
        if runs and runs[-1][2] == label and runs[-1][1] + 1 == start:
            runs[-1] = (runs[-1][0], end, label)
        else:
            runs.append((start, end, label))
    return runs
