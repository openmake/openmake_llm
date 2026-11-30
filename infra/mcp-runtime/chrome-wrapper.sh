#!/bin/sh
# 컨테이너용 Chrome 실행 래퍼 — /opt/google/chrome/chrome 자리에 놓인다(실물은 chrome.real).
# MCP 서버(chrome-devtools-mcp 등)가 옵션 없이 실행해도 화면·권한이 없는 샌드박스에서 뜨게 한다.
#  --headless=new           디스플레이가 없다
#  --no-sandbox             cap-drop ALL + no-new-privileges 라 Chrome 자체 샌드박스를 만들 수 없다(격리는 컨테이너가 맡는다)
#  --disable-dev-shm-usage  기본 /dev/shm 64MB 로는 탭이 죽는다
#  --proxy-server           사용자 서버는 egress 프록시로만 나간다(직결 경로 없음 — 프록시를 안 거치는 루프백은 컨테이너 자신이다)
set -eu
proxy="${HTTPS_PROXY:-${HTTP_PROXY:-}}"
if [ -n "$proxy" ]; then
    set -- "--proxy-server=$proxy" "$@"
fi
exec /opt/google/chrome/chrome.real --headless=new --no-sandbox --disable-dev-shm-usage --disable-gpu "$@"
