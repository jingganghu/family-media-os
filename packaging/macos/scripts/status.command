#!/bin/bash
set -u

BASE_DIR="$(cd "$(dirname "$0")" && pwd)"
set -a
[ -f "$BASE_DIR/config/service.env" ] && . "$BASE_DIR/config/service.env"
set +a
PORT="${PORT:-8787}"
URL="http://127.0.0.1:${PORT}"

if curl -fsS --max-time 2 "$URL/api/auth/status" >/dev/null 2>&1; then
  echo "家影服务运行正常：$URL"
else
  echo "家影服务当前未运行。"
fi

echo "服务日志：$BASE_DIR/logs/service.log"
echo "监控日志：$BASE_DIR/logs/monitor.log"
