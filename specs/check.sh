#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

JAR=".tla2tools.jar"
if [[ ! -f "$JAR" ]]; then
  echo "Downloading tla2tools.jar..."
  curl -sL -o "$JAR" https://github.com/tlaplus/tlaplus/releases/latest/download/tla2tools.jar
fi

JAVA_BIN="${JAVA_HOME:+$JAVA_HOME/bin/}java"
exec "$JAVA_BIN" -cp "$JAR" tlc2.TLC -config SessionStore.cfg SessionStore.tla
