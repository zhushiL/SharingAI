#!/bin/bash
STUDIO_DIR="$(cd "$(dirname "$0")" && pwd)"
"$STUDIO_DIR/start.sh"
if [ $? -ne 0 ]; then read -r -p '启动遇到问题。按 Enter 关闭…'; fi
