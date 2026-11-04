"""A native directory picker for this local desktop application."""

import json
import subprocess
import sys
import tempfile
import threading
from pathlib import Path

PICKER_LOCK = threading.Lock()


def choose_folder(initial: str, base: Path, purpose: str = "open") -> str | None:
    if sys.platform != "darwin":
        raise RuntimeError("系统文件夹选择器目前支持 macOS；可继续使用下方目录列表或粘贴路径。")
    executable = base / "native/FolderPicker.app/Contents/MacOS/FolderPicker"
    source = base / "native/FolderPicker.m"
    if not executable.exists() or source.stat().st_mtime > executable.stat().st_mtime:
        executable.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(
            [
                "/usr/bin/clang",
                "-fobjc-arc",
                "-framework",
                "AppKit",
                str(source),
                "-o",
                str(executable),
            ],
            check=True,
            capture_output=True,
            text=True,
            timeout=90,
        )
    # LaunchServices makes the panel a foreground macOS app rather than an
    # unregistered background child. A private file carries the selected path.
    with tempfile.TemporaryDirectory(prefix="sharingai-picker-") as temp:
        output = Path(temp) / "result.json"
        result = subprocess.run(
            [
                "/usr/bin/open",
                "-W",
                "-n",
                str(executable.parents[2]),
                "--args",
                initial,
                str(output),
                purpose,
            ],
            capture_output=True,
            text=True,
            timeout=300,
        )
        if result.returncode or not output.exists():
            raise RuntimeError("无法打开系统文件夹选择器，请使用目录列表或粘贴路径。")
        return json.loads(output.read_text())["path"]
