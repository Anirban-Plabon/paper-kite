#!/bin/sh
# Start the offline kite-rhel810 container with the server's limits and an X11 display.
# Usage: sh rhel-sim/run.sh [--user NAME] [--disk SIZE] [--no-check] [command ...]
#   --user alice   log in as plabon (default), alice or bob
#   --disk 5m      shrink the home folder to test a full disk (default 2g)
#   --no-check     skip the display check before the container starts
#   command        run this in a login shell instead of an interactive bash
#
# Works from Linux (Docker Engine), WSL (Docker Engine in the distro or Docker
# Desktop) and Windows (Git Bash with Docker Desktop). The container has no
# network, so the display must be a local X11 socket:
#   Linux    your desktop's X server (Xorg, or Xwayland under a Wayland session)
#   WSL      WSLg, in /tmp/.X11-unix or /mnt/wslg/.X11-unix
#   Windows  WSLg through Docker Desktop's WSL 2 engine (needs WSL with WSLg)
set -eu
user=plabon
size=2g
check=1
while [ $# -gt 0 ]; do
    case "$1" in
        --user) user=$2; shift 2 ;;
        --disk) size=$2; shift 2 ;;
        --no-check) check=0; shift ;;
        *) break ;;
    esac
done
case "$user" in
    plabon) uid=12345 ;;
    alice) uid=12346 ;;
    bob) uid=12347 ;;
    *) echo "Unknown user $user (use plabon, alice or bob)" >&2; exit 2 ;;
esac
[ $# -gt 0 ] || set -- bash

say() { echo "run.sh: $*" >&2; }

# Where this script runs, and which Docker it talks to.
case "$(uname -s)" in
    MINGW*|MSYS*|CYGWIN*) host=windows ;;
    *) if grep -qi microsoft /proc/version 2>/dev/null; then host=wsl; else host=linux; fi ;;
esac
if ! engine=$(docker info --format '{{.OperatingSystem}}' 2>&1); then
    say "cannot reach Docker: $engine"
    exit 1
fi
case "$engine" in
    *"Docker Desktop"*) desktop=1 ;;
    *) desktop=0 ;;
esac
# Git Bash would rewrite /tmp/... arguments into Windows paths.
[ "$host" = windows ] && export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*'

# The X11 socket folder as the Docker daemon sees it, and the display number.
display=${DISPLAY:-}
num=0
xdir=/tmp/.X11-unix
if [ "$desktop" = 1 ] && [ "$host" != linux ]; then
    # Docker Desktop's WSL 2 engine shares WSLg's socket at this path.
    xdir=/run/desktop/mnt/host/wslg/.X11-unix
    display=:0
elif [ "$host" = windows ]; then
    say "on Windows, run.sh needs Docker Desktop with the WSL 2 engine"
    exit 1
else
    if [ -z "$display" ]; then
        # No DISPLAY (a plain console or ssh): use the first local X server.
        for s in /tmp/.X11-unix/X* /mnt/wslg/.X11-unix/X*; do
            [ -S "$s" ] && { display=:${s##*/X}; break; }
        done
        display=${display:-:0}
    fi
    num=${display#*:}; num=${num%%.*}
    case "$display" in
        :*) if [ ! -S "$xdir/X$num" ] && [ -S "/mnt/wslg/.X11-unix/X$num" ]; then
                xdir=/mnt/wslg/.X11-unix  # WSLg's own folder, when the /tmp link is lost
            fi
            [ -S "$xdir/X$num" ] || say "no X server socket $xdir/X$num: the Qt window will not open" ;;
        *) say "DISPLAY=$display is a network display (ssh -X or a remote X server)."
           say "The container has no network, so set DISPLAY to a local one, such as :0." ;;
    esac
fi

# Let the container's user into the X server. A cookie that matches any host
# is the narrow way; xhost +local: opens the display to every local user.
cookie=
cleanup() { [ -z "$cookie" ] || rm -f "$cookie"; }
trap cleanup EXIT
trap 'exit 130' INT TERM
# WSLg, behind Docker Desktop, needs no key. The cookie lives in the home folder,
# which Docker shares more widely than /tmp (snap and Desktop see their own /tmp).
if [ "$desktop" = 0 ] && command -v xauth >/dev/null 2>&1 \
        && [ -n "$(xauth nlist "$display" 2>/dev/null)" ]; then
    mkdir -p "$HOME/.cache"
    cookie=$(mktemp "$HOME/.cache/kite-xauth.XXXXXX")
    xauth nlist "$display" | sed 's/^..../ffff/' | xauth -f "$cookie" nmerge - 2>/dev/null
    chmod 644 "$cookie"  # the container user has another uid
elif [ "$desktop" = 0 ] && command -v xhost >/dev/null 2>&1; then
    DISPLAY=$display xhost +local: >/dev/null 2>&1 || say "xhost failed: the X server may refuse the container"
fi

# docker run with the server's limits; the arguments are the command to run.
kite() {
    if [ -n "$cookie" ]; then
        set -- -v "$cookie:/tmp/.kite-xauth:ro" -e XAUTHORITY=/tmp/.kite-xauth kite-rhel810 "$@"
    else
        set -- kite-rhel810 "$@"
    fi
    $pty docker run $tty --rm --network none --read-only \
      --user "$user" --workdir "/home/$user" \
      --tmpfs /tmp:rw,nosuid,noexec \
      --tmpfs "/home/$user:rw,exec,uid=$uid,gid=$uid,size=$size" \
      --ulimit nofile=1024:1024 \
      --cap-drop ALL --security-opt no-new-privileges \
      -e DISPLAY="$display" \
      -e XDG_RUNTIME_DIR="/tmp/runtime-$user" \
      -e QTWEBENGINE_DISABLE_SANDBOX=1 \
      -v "$xdir:/tmp/.X11-unix:ro" \
      "$@"
}

# Open a Qt connection the way paper-kite will, and say why it fails.
tty= pty=
if [ "$check" = 1 ]; then
    status=0
    kite sh -c 'n=${DISPLAY#*:}; n=${n%%.*}; [ -S "/tmp/.X11-unix/X$n" ] || exit 3
        python3.12 -c "from PyQt5.QtGui import QGuiApplication; QGuiApplication([\"x\"])" >/dev/null 2>&1 || exit 4' \
        >/dev/null 2>&1 || status=$?
    case $status in
        0) ;;
        3) say "Docker cannot see the X socket $xdir/X$num, so the Qt window will not open."
           if [ "$desktop" = 1 ]; then
               say "Docker Desktop for Linux runs containers in a VM, which cannot reach your display."
               say "Use Docker Engine instead: docker context use default"
           elif command -v docker | grep -q '^/snap/'; then
               say "Docker from snap has a private /tmp. Install Docker Engine from docker.com or your distro."
           fi ;;
        4) say "the X server at $display refused the container, so the Qt window will not open."
           say "Install xauth or xhost on this machine, or run: xhost +local:" ;;
        *) say "the display check failed (exit $status): the Qt window may not open" ;;
    esac
fi

tty=-i; [ -t 0 ] && [ -t 1 ] && tty=-it
if [ "$host" = windows ] && [ "$tty" = -i ] && command -v winpty >/dev/null 2>&1; then
    pty=winpty; tty=-it  # mintty is not a console: winpty gives docker one
fi

# Copy /etc/skel so ~/.bashrc loads /etc/bashrc as on the server (ll, colours).
# A login shell reads /etc/profile.d, which puts paper-kite on PATH as on the server.
kite bash -lc 'mkdir -p -m 700 "$XDG_RUNTIME_DIR"; cp -a /etc/skel/. ~ 2>/dev/null; exec "$@"' bash "$@"
