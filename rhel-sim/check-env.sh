#!/bin/sh
# Compare this container with the server profile in .systeminfo.md. Changes nothing.
fail=0
check() { # label, expected, actual
    if [ "$2" = "$3" ]; then printf 'ok    %-14s %s\n' "$1" "$3"
    else printf 'DIFF  %-14s expected %s, got %s\n' "$1" "$2" "$3"; fail=1; fi
}
first() { "$@" 2>&1 | head -1; }

echo "== Server profile"
check OS "8.10" "$(sed -n 's/.*release \([0-9.]*\).*/\1/p' /etc/redhat-release)"
printf 'info  %-14s %s\n' User "$(id -un) $(id -u) $HOME"
check Python "3.12.0" "$(python3.12 -c 'import platform; print(platform.python_version())')"
check Qt-stack "5.15.10 5.15.2" "$(python3.12 -c 'from PyQt5.QtCore import PYQT_VERSION_STR, QT_VERSION_STR; print(PYQT_VERSION_STR, QT_VERSION_STR)' 2>&1)"
check nofile "1024" "$(ulimit -n)"

echo "== Shared install"
check Command "/proj/shared/paper-kite/paper-kite" "$(command -v paper-kite)"
check Version "Paper Kite 2.0.0" "$(paper-kite --version 2>&1)"
check Read-only "yes" "$([ -w /proj/shared/paper-kite ] && echo no || echo yes)"

echo "== Tools (informational)"
for t in tar sha256sum curl git node npm gcc g++ java sqlite3 vim; do
    printf '%-10s %s\n' "$t" "$(command -v "$t" >/dev/null && first "$t" --version || echo MISSING)"
done
printf '%-10s %s\n' tmux "$(tmux -V 2>&1)"

echo "== Must be absent"
for t in dnf yum pip pip3 uv tsc go rustc chromium-browser docker podman; do
    if command -v "$t" >/dev/null; then echo "PRESENT $t"; fail=1; else echo "absent  $t"; fi
done

echo "== Network"
if python3.12 -c "import urllib.request as u; u.urlopen('https://pypi.org', timeout=5)" 2>/dev/null; then
    echo "REACHABLE pypi.org (run with --network none)"; fail=1
else
    echo "offline"
fi

echo "== Qt libraries"
qt=$(python3.12 -c 'import PyQt5, os; print(os.path.join(os.path.dirname(PyQt5.__file__), "Qt5"))')
missing=$(for f in "$qt"/libexec/QtWebEngineProcess "$qt"/lib/libQt5WebEngineCore.so.5 \
        "$qt"/plugins/platforms/libqxcb.so "$qt"/lib/libQt5XcbQpa.so.5; do ldd "$f"; done \
    | grep 'not found' | sort -u)
if [ -n "$missing" ]; then echo "$missing"; fail=1; else echo "all shared libraries resolve"; fi
echo "DISPLAY=${DISPLAY:-none}"

[ "$fail" = 0 ] && echo "== Matches the profile" || echo "== Differences above (DIFF / PRESENT / not found)"
