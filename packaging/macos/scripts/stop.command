#!/bin/bash
set -u

BASE_DIR="$(cd "$(dirname "$0")" && pwd)"
RUN_DIR="$BASE_DIR/run"

stop_pid_file() {
  local file="$1"
  if [ ! -f "$file" ]; then
    return
  fi
  local pid
  pid="$(cat "$file")"
  if kill -0 "$pid" 2>/dev/null; then
    kill "$pid" 2>/dev/null || true
    for _ in $(seq 1 20); do
      kill -0 "$pid" 2>/dev/null || break
      sleep 0.25
    done
    kill -9 "$pid" 2>/dev/null || true
  fi
  rm -f "$file"
}

stop_pid_file "$RUN_DIR/monitor.pid"
stop_pid_file "$RUN_DIR/service.pid"
rmdir "$RUN_DIR/monitor.lock" 2>/dev/null || true
echo "家影服务已停止。"
