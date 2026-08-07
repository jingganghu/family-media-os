#!/bin/bash
set -u

BASE_DIR="$(cd "$(dirname "$0")/.." && pwd)"
RUN_DIR="$BASE_DIR/run"
LOG_DIR="$BASE_DIR/logs"
SERVER_LOG="$LOG_DIR/service.log"
MONITOR_LOG="$LOG_DIR/monitor.log"
PID_FILE="$RUN_DIR/service.pid"
MONITOR_PID_FILE="$RUN_DIR/monitor.pid"
LOCK_DIR="$RUN_DIR/monitor.lock"
CONFIG_FILE="$BASE_DIR/config/service.env"
PACKAGE_FILE="$BASE_DIR/config/package.env"

mkdir -p "$RUN_DIR" "$LOG_DIR" "$BASE_DIR/data/photos"
if ! mkdir "$LOCK_DIR" 2>/dev/null; then
  exit 0
fi
server_pid=""
cleanup() {
  if [ -n "$server_pid" ] && kill -0 "$server_pid" 2>/dev/null; then
    kill "$server_pid" 2>/dev/null || true
  fi
  rm -f "$PID_FILE" "$MONITOR_PID_FILE"
  rmdir "$LOCK_DIR" 2>/dev/null || true
}
trap cleanup EXIT
trap 'cleanup; exit 0' INT TERM
echo $$ > "$MONITOR_PID_FILE"

set -a
[ -f "$CONFIG_FILE" ] && . "$CONFIG_FILE"
[ -f "$PACKAGE_FILE" ] && . "$PACKAGE_FILE"
set +a

HOST="${HOST:-0.0.0.0}"
PORT="${PORT:-8787}"
DEVICE_NAME="${DEVICE_NAME:-家庭影像库}"
DATA_ROOT="$BASE_DIR/data"
PHOTO_ROOT="$DATA_ROOT/photos"
WEB_ROOT="$BASE_DIR/dist"
PATH="$BASE_DIR/bin:/usr/bin:/bin:/usr/sbin:/sbin"
export HOST PORT DEVICE_NAME DATA_ROOT PHOTO_ROOT WEB_ROOT PATH

rotate_log() {
  local file="$1"
  if [ -f "$file" ] && [ "$(stat -f%z "$file" 2>/dev/null || echo 0)" -gt 10485760 ]; then
    mv -f "$file" "$file.1"
  fi
}

restart_count=0
while [ "$restart_count" -lt 5 ]; do
  rotate_log "$SERVER_LOG"
  printf '%s 启动家影服务（第 %s 次）\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$((restart_count + 1))" >> "$MONITOR_LOG"
  "$BASE_DIR/runtime/node" "$BASE_DIR/app/server.mjs" >> "$SERVER_LOG" 2>&1 &
  server_pid=$!
  echo "$server_pid" > "$PID_FILE"
  started_at="$(date +%s)"
  health_failures=0
  while kill -0 "$server_pid" 2>/dev/null; do
    sleep 5
    if curl -fsS --max-time 2 "http://127.0.0.1:${PORT}/api/auth/status" >/dev/null 2>&1; then
      health_failures=0
    else
      health_failures=$((health_failures + 1))
      if [ "$health_failures" -ge 6 ]; then
        printf '%s 健康检查连续失败，正在重启服务\n' "$(date '+%Y-%m-%d %H:%M:%S')" >> "$MONITOR_LOG"
        kill "$server_pid" 2>/dev/null || true
        break
      fi
    fi
  done
  wait "$server_pid"
  exit_code=$?
  server_pid=""
  rm -f "$PID_FILE"

  runtime="$(( $(date +%s) - started_at ))"
  printf '%s 服务退出，状态码 %s，运行 %s 秒\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$exit_code" "$runtime" >> "$MONITOR_LOG"
  if [ "$runtime" -ge 60 ]; then
    restart_count=0
  else
    restart_count=$((restart_count + 1))
  fi
  sleep 3
done

printf '%s 连续启动失败，已停止自动重启\n' "$(date '+%Y-%m-%d %H:%M:%S')" >> "$MONITOR_LOG"
