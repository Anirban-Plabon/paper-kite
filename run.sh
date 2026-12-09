#!/bin/sh
# paper-kite launcher. Copy the whole folder to the server and run ./run.sh [VAULT] [options].
#   ./run.sh --self-check     check this machine (Python, libraries, display, editor engine)
#   ./run.sh --debug          also log to the terminal
#   ./run.sh --devtools       Chromium inspector on 127.0.0.1:9222
# PAPER_KITE_PYTHON picks the interpreter (default: ./.venv if present, then python3.12, then python3).
HERE="$(cd "$(dirname "$0")" && pwd)"
PY="${PAPER_KITE_PYTHON:-}"
if [ -z "$PY" ] && [ -x "$HERE/.venv/bin/python" ]; then
  PY="$HERE/.venv/bin/python"   # developer machine: the pinned libraries live in .venv
fi
if [ -z "$PY" ]; then
  if command -v python3.12 >/dev/null 2>&1; then PY=python3.12; else PY=python3; fi
fi
PYTHONPATH="$HERE${PYTHONPATH:+:$PYTHONPATH}" "$PY" -m paper_kite "$@"
code=$?
if [ "$code" -ge 128 ]; then
  echo "paper-kite stopped while starting (exit code $code)." >&2
  echo "Run:  $0 --self-check   to see which part of the system is missing." >&2
fi
exit "$code"
