#!/bin/sh
# Start the offline kite-rhel810 container with the server's limits and an X11 display.
# Usage: sh rhel-sim/run.sh [--user NAME] [--disk SIZE] [--relay] [--no-check] [command ...]
#   --user alice   log in as plabon (default), alice or bob
#   --disk 5m      shrink the home folder to test a full disk (default 2g)
#   --relay        reach the display through the relay below, without trying it directly
#   --no-check     skip the display check before the container starts
#   command        run this in a login shell instead of an interactive bash
#
# Works from Linux (Docker Engine), WSL (Docker Engine in the distro or Docker
# Desktop) and Windows (Git Bash with Docker Desktop). The container has no
# network, so the display must be a local X11 socket:
#   Linux    your desktop's X server (Xorg, or Xwayland under a Wayland session)
#   WSL      WSLg, in /tmp/.X11-unix or /mnt/wslg/.X11-unix
#   Windows  WSLg through Docker Desktop's WSL 2 engine (needs WSL with WSLg)
# When the container cannot use the X socket directly (a stale or abstract-only
# socket, snap Docker's private /tmp, an X server that refuses other users),
# a small relay running as you passes the container's X traffic to your display.
set -eu
user=plabon
size=2g
check=1
relay=0
while [ $# -gt 0 ]; do
    case "$1" in
        --user) user=$2; shift 2 ;;
        --disk) size=$2; shift 2 ;;
        --relay) relay=1; shift ;;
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
            fi ;;
        *) say "DISPLAY=$display is a network display (ssh -X or a remote X server)."
           say "The container has no network, so set DISPLAY to a local one, such as :0." ;;
    esac
fi

cookie= relaydir= relaypid=
cleanup() {
    [ -z "$relaypid" ] || kill "$relaypid" 2>/dev/null || true
    [ -z "$relaydir" ] || rm -rf "$relaydir"
    [ -z "$cookie" ] || rm -f "$cookie"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

# Let the container's user into the X server. A cookie that matches any host
# is the narrow way; xhost +local: opens the display to every local user.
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

# The X11 connection setup, as Xlib sends it, done by hand inside the container.
# Prints "ok", or what went wrong: no socket, the connect error, or the X server's reason.
handshake='
import os, socket, struct, sys
n = os.environ["DISPLAY"].split(":")[1].split(".")[0]
path = "/tmp/.X11-unix/X" + n
if not os.path.exists(path):
    print("no X socket inside the container"); sys.exit(3)
s = socket.socket(socket.AF_UNIX)
s.settimeout(10)
try:
    s.connect(path)
except OSError as e:
    print("connect " + e.strerror); sys.exit(5)
name = data = b""
try:
    raw = open(os.environ.get("XAUTHORITY", "/nonexistent"), "rb").read()
except OSError:
    raw = b""
i = 0
def field():
    global i
    size = struct.unpack(">H", raw[i:i + 2])[0]
    value = raw[i + 2:i + 2 + size]
    i += 2 + size
    return value
while i + 2 <= len(raw):
    i += 2
    field(); number = field(); kind = field(); key = field()
    if number.decode() == n and kind == b"MIT-MAGIC-COOKIE-1":
        name, data = kind, key
        break
pad = lambda b: b + b"\0" * (-len(b) % 4)
try:
    s.sendall(struct.pack("<cxHHHHxx", b"l", 11, 0, len(name), len(data)) + pad(name) + pad(data))
    head = s.recv(8)
except OSError as e:
    print("connect " + e.strerror); sys.exit(5)
if head[:1] == b"\1":
    print("ok"); sys.exit(0)
reason = s.recv(head[1]).decode(errors="replace").strip() if len(head) > 1 and head[1] else ""
print("refused " + (reason or "the connection was closed")); sys.exit(4)
'

# Runs on this machine as you: listens on a socket the container can reach and
# joins each connection to the display, trying the abstract socket first as Xlib does.
# File descriptors must pass too: DRI3 replies carry one, and libGL waits for it forever.
relay_py='
import array, os, socket, sys, threading
path, n = sys.argv[1], sys.argv[2]
def upstream():
    for where in ("\0/tmp/.X11-unix/X" + n, "/tmp/.X11-unix/X" + n, "/mnt/wslg/.X11-unix/X" + n):
        s = socket.socket(socket.AF_UNIX)
        try:
            s.connect(where)
            return s
        except OSError:
            s.close()
if path == "--test":  # can this machine reach the display at all?
    sys.exit(0 if upstream() else 1)
def pipe(a, b):
    try:
        while True:
            chunk, extra, _, _ = a.recvmsg(65536, socket.CMSG_SPACE(64 * 4))
            if not chunk:
                break
            sent = b.sendmsg([chunk], extra) if extra else 0
            for _, _, data in extra:
                for fd in array.array("i", data):
                    os.close(fd)
            b.sendall(chunk[sent:])
    except OSError:
        pass
    for s in (a, b):
        try:
            s.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
listener = socket.socket(socket.AF_UNIX)
listener.bind(path)
os.chmod(path, 0o777)
listener.listen(16)
while True:
    client, _ = listener.accept()
    server = upstream()
    if server is None:
        client.close()
        continue
    threading.Thread(target=pipe, args=(client, server), daemon=True).start()
    threading.Thread(target=pipe, args=(server, client), daemon=True).start()
'

start_relay() {
    py=$(command -v python3 || true)
    [ -n "$py" ] || { say "python3 is not installed here, so the display relay cannot start"; return 1; }
    "$py" -c "$relay_py" --test "$num" || return 1
    mkdir -p "$HOME/.cache"
    relaydir=$(mktemp -d "$HOME/.cache/kite-x11.XXXXXX")
    chmod 755 "$relaydir"
    "$py" -c "$relay_py" "$relaydir/X$num" "$num" 2>/dev/null &
    relaypid=$!
    i=0
    while [ ! -S "$relaydir/X$num" ] && [ $i -lt 50 ]; do sleep 0.1; i=$((i + 1)); done
    [ -S "$relaydir/X$num" ] || { say "the display relay did not start"; return 1; }
    xdir=$relaydir
}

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
      --shm-size 1g \
      --ulimit nofile=1024:1024 \
      --cap-drop ALL --security-opt no-new-privileges \
      --security-opt label=disable \
      -e DISPLAY="$display" \
      -e XDG_RUNTIME_DIR="/tmp/runtime-$user" \
      -e QTWEBENGINE_DISABLE_SANDBOX=1 \
      -v "$xdir:/tmp/.X11-unix:ro" \
      "$@"
}
probe() { kite python3.12 -c "$handshake" 2>/dev/null || true; }

# Can the container talk to the display? If not, try the relay, then say why.
tty= pty=
local_display=1
case "$display" in :*) ;; *) local_display=0 ;; esac
can_relay=0
[ "$desktop" = 0 ] && [ "$local_display" = 1 ] && can_relay=1
if [ "$relay" = 1 ] && [ "$can_relay" = 1 ]; then
    start_relay || true
fi
if [ "$check" = 1 ] && [ "$local_display" = 1 ]; then
    direct=$(probe)
    result=$direct
    if [ "$direct" != ok ] && [ "$can_relay" = 1 ] && [ -z "$relaydir" ] && start_relay; then
        result=$(probe)
        [ "$result" = ok ] && say "the X socket did not work directly (${direct:-no answer}); using a display relay"
    fi
    if [ "$result" != ok ]; then
        say "the Qt window will not open: ${result:-the display check did not run}"
        [ -z "$relaydir" ] || [ "$direct" = "$result" ] || say "directly: ${direct:-no answer}"
        case "$result" in
            "no X socket"*)
                if [ "$desktop" = 1 ]; then
                    say "Docker Desktop for Linux runs containers in a VM, which cannot reach your display."
                    say "Use Docker Engine instead: docker context use default"
                elif command -v docker | grep -q '^/snap/'; then
                    say "Docker from snap has a private /tmp. Install Docker Engine from docker.com or your distro."
                else
                    say "No X server socket for $display. Is a graphical session running? (echo \$DISPLAY)"
                fi ;;
            "connect Permission denied"*)
                say "A security policy (SELinux or AppArmor) or the socket's mode blocks the container." ;;
            connect*)
                say "Nothing answers on that socket: is the X server for $display running?" ;;
            refused*)
                say "The X server refuses the container's user. Try: xhost +local:" ;;
        esac
    fi
fi

tty=-i; [ -t 0 ] && [ -t 1 ] && tty=-it
if [ "$host" = windows ] && [ "$tty" = -i ] && command -v winpty >/dev/null 2>&1; then
    pty=winpty; tty=-it  # mintty is not a console: winpty gives docker one
fi

# Copy /etc/skel so ~/.bashrc loads /etc/bashrc as on the server (ll, colours).
# A login shell reads /etc/profile.d, which puts paper-kite on PATH as on the server.
kite bash -lc 'mkdir -p -m 700 "$XDG_RUNTIME_DIR"; cp -a /etc/skel/. ~ 2>/dev/null; exec "$@"' bash "$@"
