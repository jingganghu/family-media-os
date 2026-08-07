#!/bin/bash
set -e

BASE_DIR="$(cd "$(dirname "$0")" && pwd)"
"$BASE_DIR/stop.command"
sleep 1
"$BASE_DIR/start.command"
