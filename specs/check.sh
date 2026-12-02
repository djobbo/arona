#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

JAR=".tla2tools.jar"
if [[ ! -f "$JAR" ]]; then
  echo "Downloading tla2tools.jar..."
  curl -sL -o "$JAR" https://github.com/tlaplus/tlaplus/releases/latest/download/tla2tools.jar
fi

JAVA_BIN="${JAVA_HOME:+$JAVA_HOME/bin/}java"
# -coverage 1 prints how often each action fired. An action with zero hits is a
# dead branch: the model proves nothing about it, so the coverage report is part
# of the check rather than an optional extra.
exec "$JAVA_BIN" -cp "$JAR" tlc2.TLC -coverage 1 -config SessionStore.cfg SessionStore.tla
