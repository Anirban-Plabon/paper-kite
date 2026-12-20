#!/bin/sh
# Run the checkout with a private Python environment, test vault and preferences.
set -eu
cd -- "$(dirname -- "$0")"
env_dir="$PWD/.test-env"
python="$env_dir/bin/python"
notes="$env_dir/Notes"

case "${1:-}" in
    ""|--no-open|--check) ;;
    *) echo 'Usage: bash test.sh [--no-open | --check]' >&2; exit 2 ;;
esac

if [ ! -x "$python" ]; then
    python3.12 -I -m venv --without-pip --copies "$env_dir"
fi
export XDG_CONFIG_HOME="$env_dir/config"
export XDG_CACHE_HOME="$env_dir/cache"
export XDG_DATA_HOME="$env_dir/data"

if [ ! -d "$notes" ]; then
    mkdir -p "$notes/Examples" "$notes/assets"
    cp docs/workspace.png "$notes/assets/workspace.png"
    cp tests/samples/blocks.md.in "$notes/Examples/Blocks.md"
    cp tests/samples/start.md.in "$notes/Start here.md"
fi

# Ignore inherited PYTHONPATH and user packages, even inside an activated shell.
if [ "${1:-}" = --check ]; then
    "$python" -EsB -c 'import paperkite, sys; print("Python", sys.version.split()[0], "using", paperkite.__file__)'
    exec "$python" -EsB -m unittest tests.test_browser tests.test_vault
fi
exec "$python" -EsB -m paperkite "${1:---browser}" "$notes"
