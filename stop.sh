#!/bin/bash
set -euo pipefail
STUDIO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STUDIO_PYTHON="$STUDIO_DIR/.venv/bin/python"
if [ ! -x "$STUDIO_PYTHON" ]; then STUDIO_PYTHON="$(command -v python3)"; fi
exec "$STUDIO_PYTHON" "$STUDIO_DIR/launch.py" --stop
