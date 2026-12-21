#!/bin/sh
# Pack a release bundle and build the kite-rhel810 image.
# Usage: sh rhel-sim/build.sh [REF]
#   no REF   pack the working tree as it is now, committed or not (for testing)
#   REF      pack a git tag or commit, e.g. v2.0.0 (for a release)
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
ref=${1:-}
cd "$here"

rm -rf ship && mkdir ship
if [ -z "$ref" ]; then
    (cd .. && git ls-files -z --cached --others --exclude-standard --deduplicate \
        | tar --null --ignore-failed-read -cf - -T -) | tar -x -C ship
    ref="working tree"
else
    git -C .. archive "$ref" | tar -x -C ship
fi
(cd ship && sha256sum dist/paper_kite-2.0.0-py3-none-any.whl > SHA256SUMS)
tar -czf paper-kite.tar.gz -C ship .
echo "Bundle from $ref: $(sha256sum paper-kite.tar.gz)"

docker build -t kite-rhel810 .
