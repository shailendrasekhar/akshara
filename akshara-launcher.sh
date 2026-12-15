#!/bin/bash
# AKSHARA launcher — runs the app in its uv environment.
# Symlink it onto your PATH (see README); it finds the repo through the symlink.
APP_DIR="$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")"
# Desktop launchers don't read your shell profile, so look for uv in its default spot too
UV="$(command -v uv || echo "$HOME/.local/bin/uv")"
exec "$UV" run --project "$APP_DIR" python "$APP_DIR/main.py" "$@"
