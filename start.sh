#!/bin/bash
set -euo pipefail
STUDIO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$STUDIO_DIR"
if [ -x "$STUDIO_DIR/.venv/bin/python" ]; then
  STUDIO_PYTHON="$STUDIO_DIR/.venv/bin/python"
else
  STUDIO_PYTHON="${SHARINGAI_PYTHON:-$(command -v python3)}"
  "$STUDIO_PYTHON" -c 'import sys; assert sys.version_info >= (3,10), "需要 Python 3.10 或更新版本"'
  "$STUDIO_PYTHON" -m venv "$STUDIO_DIR/.venv"
  STUDIO_PYTHON="$STUDIO_DIR/.venv/bin/python"
fi
STUDIO_REQUIREMENTS_HASH="$(shasum requirements.txt | cut -d ' ' -f 1)"
if [ ! -f .venv/requirements.hash ] || [ "$(cat .venv/requirements.hash)" != "$STUDIO_REQUIREMENTS_HASH" ]; then
  "$STUDIO_PYTHON" -m pip install -r requirements.txt
  echo "$STUDIO_REQUIREMENTS_HASH" > .venv/requirements.hash
fi
exec "$STUDIO_PYTHON" launch.py "$@"
