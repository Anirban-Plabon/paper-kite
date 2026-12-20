#!/bin/sh
# Install the local Python wheel without modifying the OS-managed interpreter.
set -eu

project=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
cd "$project"
venv="$project/.venv"
target="$venv/bin/paperkite"
wheel="$project/dist/paper_kite-2.0.0-py3-none-any.whl"

if [ ! -f "$wheel" ]; then
    printf '%s\n' 'The prebuilt wheel is missing. Run directly from the project with python3.12 -m paperkite instead.' >&2
    exit 1
fi
if [ ! -f "$venv/pyvenv.cfg" ]; then
    python3.12 -m venv --copies "$venv"
fi
"$venv/bin/python" -m pip --disable-pip-version-check install --no-cache-dir --no-index --force-reinstall "$wheel"
"$target" --version

bin="$HOME/.local/bin"
command="$bin/paperkite"
mkdir -p "$bin"
if [ ! -e "$command" ] && [ ! -L "$command" ]; then
    ln -s "$target" "$command"
elif [ ! "$target" -ef "$command" ]; then
    printf 'Existing command left in place at %s. Use %s instead.\n' "$command" "$target" >&2
    exit 1
fi
case ":${PATH:-}:" in
    *":$bin:"*) printf '%s\n' 'Ready. Run paperkite from any notes folder.' ;;
    *) printf '%s\n' 'To use paperkite in this shell, run' 'export PATH="$HOME/.local/bin:$PATH"' ;;
esac
