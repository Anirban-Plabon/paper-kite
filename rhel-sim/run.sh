#!/bin/sh
# Start the offline kite-rhel810 container with the server's limits and an X11 display.
# Usage: sh rhel-sim/run.sh [--user NAME] [--disk SIZE] [command ...]
#   --user alice   log in as plabon (default), alice or bob
#   --disk 5m      shrink the home folder to test a full disk (default 2g)
#   command        run this in a login shell instead of an interactive bash
set -eu
user=plabon
size=2g
while [ $# -gt 0 ]; do
    case "$1" in
        --user) user=$2; shift 2 ;;
        --disk) size=$2; shift 2 ;;
        *) break ;;
    esac
done
case "$user" in
    plabon) uid=12345 ;;
    alice) uid=12346 ;;
    bob) uid=12347 ;;
    *) echo "Unknown user $user (use plabon, alice or bob)" >&2; exit 2 ;;
esac

xhost +local: >/dev/null 2>&1 || echo "xhost failed: the Qt window may not open" >&2
tty=-i; [ -t 0 ] && tty=-it
[ $# -gt 0 ] || set -- bash

# A login shell reads /etc/profile.d, which puts paper-kite on PATH as on the server.
exec docker run --rm $tty \
  --network none --read-only \
  --user "$user" --workdir "/home/$user" \
  --tmpfs /tmp:rw,nosuid,noexec \
  --tmpfs "/home/$user:rw,exec,uid=$uid,gid=$uid,size=$size" \
  --ulimit nofile=1024:1024 \
  --cap-drop ALL --security-opt no-new-privileges \
  -e DISPLAY="${DISPLAY:-:0}" \
  -e QTWEBENGINE_DISABLE_SANDBOX=1 \
  -v /tmp/.X11-unix:/tmp/.X11-unix:ro \
  kite-rhel810 bash -lc 'exec "$@"' bash "$@"
