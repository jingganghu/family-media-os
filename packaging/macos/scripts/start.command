#!/bin/bash
set -u

BASE_DIR="$(cd "$(dirname "$0")" && pwd)"
CONFIG_FILE="$BASE_DIR/config/service.env"
PACKAGE_FILE="$BASE_DIR/config/package.env"
RUN_DIR="$BASE_DIR/run"
LOG_DIR="$BASE_DIR/logs"
mkdir -p "$RUN_DIR" "$LOG_DIR" "$BASE_DIR/data/photos"

set -a
[ -f "$CONFIG_FILE" ] && . "$CONFIG_FILE"
[ -f "$PACKAGE_FILE" ] && . "$PACKAGE_FILE"
set +a
PORT="${PORT:-8787}"
EXPECTED_ARCH="${PACKAGE_ARCH:-unknown}"
CURRENT_ARCH="$(uname -m)"
URL="http://127.0.0.1:${PORT}"

if [ "$EXPECTED_ARCH" != "$CURRENT_ARCH" ]; then
  echo "这个安装包适用于 ${EXPECTED_ARCH}，当前电脑是 ${CURRENT_ARCH}。"
  read -r -p "按回车键关闭..."
  exit 1
fi

xattr -dr com.apple.quarantine "$BASE_DIR" 2>/dev/null || true
chmod 700 "$BASE_DIR/runtime/node" "$BASE_DIR/bin/ffmpeg" "$BASE_DIR/bin/ffprobe" "$BASE_DIR/app/monitor.sh" 2>/dev/null || true

if curl -fsS --max-time 2 "$URL/api/auth/status" >/dev/null 2>&1; then
  echo "家影服务已经运行。"
  open "$URL"
  exit 0
fi

if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "端口 ${PORT} 已被其他程序占用，请修改 config/service.env 中的 PORT。"
  read -r -p "按回车键关闭..."
  exit 1
fi

if [ -f "$RUN_DIR/monitor.pid" ] && kill -0 "$(cat "$RUN_DIR/monitor.pid")" 2>/dev/null; then
  echo "监控程序正在等待服务启动。"
else
  rm -f "$RUN_DIR/monitor.pid" "$RUN_DIR/service.pid"
  nohup "$BASE_DIR/app/monitor.sh" >/dev/null 2>&1 &
fi

echo "正在启动家影服务..."
for _ in $(seq 1 30); do
  if curl -fsS --max-time 2 "$URL/api/auth/status" >/dev/null 2>&1; then
    echo "家影服务已启动：$URL"
    LAN_IP="$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || true)"
    [ -n "$LAN_IP" ] && echo "手机访问：http://${LAN_IP}:${PORT}"
    open "$URL"
    exit 0
  fi
  sleep 1
done

echo "服务启动失败，请查看 logs/service.log 和 logs/monitor.log。"
read -r -p "按回车键关闭..."
exit 1
