#!/bin/sh
set -eu

mkdir -p /tmp/.X11-unix
chmod 1777 /tmp/.X11-unix
Xvfb :0 -screen 0 1280x720x24 -nolisten tcp &
XVFB_PID=$!
fluxbox &
FLUXBOX_PID=$!
x11vnc -display :0 -forever -shared -nopw -rfbport 5900 -localhost &
VNC_PID=$!
websockify --web /usr/share/novnc 6080 localhost:5900 &
WEBSOCKIFY_PID=$!

cleanup() {
  kill "$WEBSOCKIFY_PID" "$VNC_PID" "$FLUXBOX_PID" "$XVFB_PID" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

/usr/lib/wine/wine64 "$1" &
APP_PID=$!
wait "$APP_PID" || true

# Keep the desktop reachable after an app exits; the server expires the session.
while :; do
  sleep 3600 &
  wait "$!"
done
