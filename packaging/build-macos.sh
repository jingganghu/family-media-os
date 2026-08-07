#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
OUTPUT_DIR="$SCRIPT_DIR/output"
BUILD_DIR="$SCRIPT_DIR/.build"
CACHE_DIR="$SCRIPT_DIR/.cache"
NODE_VERSION="${NODE_VERSION:-24.14.0}"
PACKAGE_VERSION="$(node -p "require('$PROJECT_ROOT/package.json').version")"
ARCH="$(uname -m)"

case "$ARCH" in
  arm64) NODE_ARCH="arm64" ;;
  x86_64) NODE_ARCH="x64" ;;
  *) echo "不支持的 macOS 架构: $ARCH" >&2; exit 1 ;;
esac

PACKAGE_NAME="family-media-os-macos-${NODE_ARCH}-${PACKAGE_VERSION}"
PACKAGE_ROOT="$BUILD_DIR/$PACKAGE_NAME"
NODE_ARCHIVE="node-v${NODE_VERSION}-darwin-${NODE_ARCH}.tar.gz"
NODE_URL="https://nodejs.org/dist/v${NODE_VERSION}/${NODE_ARCHIVE}"

mkdir -p "$OUTPUT_DIR" "$BUILD_DIR" "$CACHE_DIR"
rm -rf "$PACKAGE_ROOT"
mkdir -p "$PACKAGE_ROOT/app" "$PACKAGE_ROOT/bin" "$PACKAGE_ROOT/config" \
  "$PACKAGE_ROOT/data/photos" "$PACKAGE_ROOT/logs" "$PACKAGE_ROOT/run" "$PACKAGE_ROOT/runtime"

cd "$PROJECT_ROOT"
npm run build
npx esbuild server/index.ts \
  --bundle \
  --packages=external \
  --platform=node \
  --format=esm \
  --target=node24 \
  --outfile="$PACKAGE_ROOT/app/server.mjs"

node -e "const packageJson = require('./package.json'); require('fs').writeFileSync('$PACKAGE_ROOT/package.json', JSON.stringify({ name: packageJson.name, version: packageJson.version, private: true, type: 'module', dependencies: packageJson.dependencies }, null, 2) + '\\n')"
npm install --omit=dev --ignore-scripts --no-package-lock --prefix "$PACKAGE_ROOT"
cp -R dist "$PACKAGE_ROOT/dist"

if [ ! -f "$CACHE_DIR/$NODE_ARCHIVE" ]; then
  echo "下载 Node.js v${NODE_VERSION} (${NODE_ARCH})..."
  curl --fail --location --retry 3 --connect-timeout 10 --max-time 300 "$NODE_URL" --output "$CACHE_DIR/$NODE_ARCHIVE"
fi

EXPECTED_SHA="$(curl --fail --silent --show-error --retry 3 --connect-timeout 10 --max-time 30 "https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt" | awk -v file="$NODE_ARCHIVE" '$2 == file { print $1 }')"
ACTUAL_SHA="$(shasum -a 256 "$CACHE_DIR/$NODE_ARCHIVE" | awk '{ print $1 }')"
if [ -z "$EXPECTED_SHA" ] || [ "$EXPECTED_SHA" != "$ACTUAL_SHA" ]; then
  echo "Node.js 运行时校验失败" >&2
  exit 1
fi

tar -xzf "$CACHE_DIR/$NODE_ARCHIVE" -C "$CACHE_DIR"
cp "$CACHE_DIR/node-v${NODE_VERSION}-darwin-${NODE_ARCH}/bin/node" "$PACKAGE_ROOT/runtime/node"

FFMPEG_PATH="$(node -e "import('ffmpeg-static').then((module) => console.log(module.default))")"
FFPROBE_PATH="$(node -e "import('@ffprobe-installer/ffprobe').then((module) => console.log((module.default || module).path))")"
cp "$FFMPEG_PATH" "$PACKAGE_ROOT/bin/ffmpeg"
cp "$FFPROBE_PATH" "$PACKAGE_ROOT/bin/ffprobe"

for binary in "$PACKAGE_ROOT/runtime/node" "$PACKAGE_ROOT/bin/ffmpeg" "$PACKAGE_ROOT/bin/ffprobe"; do
  if ! lipo -archs "$binary" | tr ' ' '\n' | grep -qx "$ARCH"; then
    echo "二进制架构不匹配: $binary" >&2
    exit 1
  fi
done

cp "$SCRIPT_DIR/macos/scripts/monitor.sh" "$PACKAGE_ROOT/app/monitor.sh"
cp "$SCRIPT_DIR/macos/scripts/start.command" "$PACKAGE_ROOT/start.command"
cp "$SCRIPT_DIR/macos/scripts/stop.command" "$PACKAGE_ROOT/stop.command"
cp "$SCRIPT_DIR/macos/scripts/restart.command" "$PACKAGE_ROOT/restart.command"
cp "$SCRIPT_DIR/macos/scripts/status.command" "$PACKAGE_ROOT/status.command"
cp "$SCRIPT_DIR/macos/service.env" "$PACKAGE_ROOT/config/service.env"
cp "$SCRIPT_DIR/macos/README.txt" "$PACKAGE_ROOT/使用说明.txt"
cp "$PROJECT_ROOT/部署教程.md" "$PACKAGE_ROOT/部署教程.md"
cp "$SCRIPT_DIR/macos/THIRD_PARTY_NOTICES.txt" "$PACKAGE_ROOT/THIRD_PARTY_NOTICES.txt"

printf 'PACKAGE_VERSION=%s\nPACKAGE_ARCH=%s\nNODE_VERSION=%s\n' \
  "$PACKAGE_VERSION" "$ARCH" "$NODE_VERSION" > "$PACKAGE_ROOT/config/package.env"
touch "$PACKAGE_ROOT/data/photos/.keep" "$PACKAGE_ROOT/logs/.keep" "$PACKAGE_ROOT/run/.keep"
chmod 700 "$PACKAGE_ROOT"/*.command "$PACKAGE_ROOT/app/monitor.sh" \
  "$PACKAGE_ROOT/runtime/node" "$PACKAGE_ROOT/bin/ffmpeg" "$PACKAGE_ROOT/bin/ffprobe"

ZIP_PATH="$OUTPUT_DIR/${PACKAGE_NAME}.zip"
rm -f "$ZIP_PATH" "$ZIP_PATH.sha256"
COPYFILE_DISABLE=1 ditto -c -k --norsrc --keepParent "$PACKAGE_ROOT" "$ZIP_PATH"
shasum -a 256 "$ZIP_PATH" > "$ZIP_PATH.sha256"

echo ""
echo "打包完成:"
echo "  $ZIP_PATH"
echo "  $ZIP_PATH.sha256"
