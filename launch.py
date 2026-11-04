#!/usr/bin/env python3
"""Start or stop the local SharingAI server independently of the terminal."""

import argparse
import json
import os
import signal
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
import webbrowser
from pathlib import Path

BASE = Path(__file__).resolve().parent


def is_running(url: str) -> bool:
    try:
        with urllib.request.urlopen(url + "/api/health", timeout=1) as response:
            health = json.load(response)
        return (
            health.get("app") == "SharingAI"
            and health.get("root") == str(BASE)
            and health.get("annotationFormat") == "lerobot-subtasks"
            and health.get("annotationVersion") == 3
        )
    except (OSError, ValueError):
        return False


def stop_server(pid_file: Path) -> None:
    if not pid_file.exists():
        print("没有记录中的 SharingAI 进程")
        return
    try:
        info = json.loads(pid_file.read_text())
        pid = int(info["pid"])
        if pid <= 0 or info.get("root") != str(BASE):
            raise ValueError("进程记录与当前项目不匹配")
    except (ValueError, KeyError, TypeError) as error:
        raise RuntimeError(f"无法读取进程记录 {pid_file}：{error}") from error
    command = subprocess.run(
        ["ps", "-p", str(pid), "-o", "command="], capture_output=True, text=True, check=False
    ).stdout
    if "uvicorn" in command and str(BASE) in command:
        try:
            os.kill(pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        print("SharingAI 已停止，草稿已保留。")
    else:
        print("原进程已结束，无需停止。")
    pid_file.unlink(missing_ok=True)


def main() -> int:
    parser = argparse.ArgumentParser(description="SharingAI local app")
    parser.add_argument("--stop", action="store_true")
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()
    local = Path(os.getenv("SHARINGAI_HOME", str(BASE / ".local"))).expanduser().resolve()
    local.mkdir(parents=True, exist_ok=True)
    pid_file = local / "server.json"
    if args.stop:
        stop_server(pid_file)
        return 0
    port = int(os.getenv("SHARINGAI_PORT", "8765"))
    if not 1 <= port <= 65535:
        raise ValueError("SHARINGAI_PORT 必须在 1–65535 之间")
    url = f"http://127.0.0.1:{port}"
    if is_running(url):
        print(f"SharingAI 已在运行：{url}")
        if not args.no_browser:
            webbrowser.open(url)
        return 0
    if not (BASE / "frontend/dist/index.html").is_file():
        raise RuntimeError("缺少前端构建文件。请先执行：cd frontend && npm ci && npm run build")
    with socket.socket() as sock:
        if sock.connect_ex(("127.0.0.1", port)) == 0:
            raise RuntimeError(
                f"端口 {port} 被占用。可用 SHARINGAI_PORT=8766 ./start.sh 更换端口。"
            )
    with (local / "server.log").open("ab") as log:
        proc = subprocess.Popen(
            [
                sys.executable,
                "-m",
                "uvicorn",
                "backend.app:app",
                "--app-dir",
                str(BASE),
                "--host",
                "127.0.0.1",
                "--port",
                str(port),
            ],
            cwd=BASE,
            stdout=log,
            stderr=log,
            stdin=subprocess.DEVNULL,
            start_new_session=True,
            env={**os.environ, "SHARINGAI_HOME": str(local), "SHARINGAI_AUTO_STOP": "1"},
        )
    pid_file.write_text(json.dumps({"pid": proc.pid, "port": port, "root": str(BASE)}))
    deadline = time.monotonic() + 45
    while time.monotonic() < deadline and proc.poll() is None:
        if is_running(url):
            print(
                f"SharingAI 已启动：{url}\n草稿：{local / 'workspace.sqlite3'}"
                "\n关闭最后一个工作台网页约 5 秒后自动停止；也可运行 ./stop.sh"
            )
            if not args.no_browser:
                webbrowser.open(url)
            return 0
        time.sleep(0.25)
    # A failed launch must not leave a detached server or stale PID record behind.
    if proc.poll() is None:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
    pid_file.unlink(missing_ok=True)
    raise RuntimeError(f"启动失败，请查看 {local / 'server.log'}")


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, RuntimeError) as error:
        print(error, file=sys.stderr)
        sys.exit(1)
