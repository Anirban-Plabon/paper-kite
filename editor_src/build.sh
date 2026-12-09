#!/usr/bin/env bash
# Builds the editor bundle, icons and fonts into paper_kite/web/. Developer machine only: the target server never
# needs Node. node_modules lives in a Linux-native folder because npm fails on drvfs (WSL /mnt/*).
#
# Target: QtWebEngine 5.15.2 = Chrome 83 (measured with navigator.userAgent). esbuild lowers
# syntax to chrome83; missing built-ins come from src/polyfills.js. One classic IIFE script, no
# ES modules and no chunks, so the page works from file:// with no server.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
out="$here/../paper_kite/web"
work="${PAPER_KITE_BUILD_DIR:-$HOME/.cache/paper-kite-build}"
mkdir -p "$work"
cp -f "$here/package.json" "$here/package-lock.json" "$work/"
rm -rf "$work/src" && cp -r "$here/src" "$work/src"
cd "$work"
npm ci --no-audit --no-fund --loglevel=error
npx esbuild src/index.js --bundle --format=iife --minify --target=chrome83 \
  --legal-comments=none --outfile="$out/editor.js"
# the print page's layout script, and Mermaid (large: loaded only when a note has a diagram)
npx esbuild src/print_entry.js --bundle --format=iife --minify --target=chrome83 \
  --legal-comments=none --outfile="$out/print.js"
npx esbuild src/mermaid_entry.js --bundle --format=iife --minify --target=chrome83 \
  --legal-comments=none --log-level=error --outfile="$out/mermaid.js"
# KaTeX styles and fonts (MIT; woff2 only: Chrome uses the first format it supports)
rm -rf "$out/katex" && mkdir -p "$out/katex/fonts"
cp node_modules/katex/dist/katex.min.css "$out/katex/katex.min.css"
cp node_modules/katex/dist/fonts/*.woff2 "$out/katex/fonts/"
cp node_modules/katex/LICENSE "$out/katex/LICENSE"
# Lucide line icons (ISC) for the Qt window, and the Inter font (OFL) for window and editor
rm -rf "$out/icons" "$out/fonts" && mkdir -p "$out/icons" "$out/fonts"
grep -v '^#' "$here/icons.txt" | while read -r name; do
  [ -n "$name" ] && cp "node_modules/lucide-static/icons/$name.svg" "$out/icons/"
done
cp node_modules/lucide-static/LICENSE "$out/icons/LICENSE" 2>/dev/null || true
py="${PAPER_KITE_DEV_PYTHON:-$here/../.venv/bin/python}"
"$py" "$here/convert_fonts.py" node_modules/inter-ui/web "$out/fonts"
cp node_modules/inter-ui/LICENSE.txt "$out/fonts/LICENSE.txt"
node "$here/write_build_info.mjs" "$out" "$work"
echo "built $out/editor.js"
