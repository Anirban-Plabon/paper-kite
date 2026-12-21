#!/bin/sh
# Install Paper Kite once into a shared folder that every user can read.
# Run it from the unpacked bundle, as the account that owns the shared folder:
#   sh deploy/install-shared.sh [TARGET]
# TARGET defaults to PAPERKITE_HOME in deploy/paper-kite-path.sh.
# Rerunning it swaps in the new version in one step; users then restart paper-kite.
set -eu
umask 022
src=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
target=${1:-$(. "$src/deploy/paper-kite-path.sh" && echo "$PAPERKITE_HOME")}
python=${PAPERKITE_PYTHON:-python3.12}

if ! "$python" -c 'import PyQt5.QtWebEngineWidgets' 2>/dev/null; then
    echo "warning: $python cannot import PyQt5 WebEngine, so the desktop window will not open" >&2
fi

stage="$target.new.$$"
rm -rf "$stage"
mkdir -p "$stage/app"
cp -R "$src/paperkite" "$stage/app/"
rm -rf "$stage/app/paperkite/__pycache__"
cp "$src/deploy/paper-kite" "$stage/paper-kite"
# Users only read this bytecode; the launcher stops them writing their own.
"$python" -m compileall -q -s "$stage" -p "$target" "$stage/app/paperkite"
chmod -R u+rwX,go+rX,go-w "$stage"
chmod 755 "$stage/paper-kite"

if [ -e "$target" ]; then mv "$target" "$target.old.$$"; fi
mv "$stage" "$target"
rm -rf "$target.old.$$"

"$target/paper-kite" --version
echo "Installed in $target. Users run $target/paper-kite, or paper-kite once it is on their PATH."
