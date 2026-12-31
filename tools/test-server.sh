#!/bin/bash
# 使い捨ての試験サーバー。本番のコピーを 127.0.0.1 の別ポートで動かす。
#   test-server.sh make <置き場所> <バックアップ.tar.gz> <本番のserverフォルダ>
#   test-server.sh start|stop|cmd|log <置き場所> [コマンド]
set -euo pipefail
ACT="$1"; D="$2"; PORT="${PORT:-25570}"; NAME="mchtest-$PORT"
case "$ACT" in
  make)
    mkdir "$D"; tar -xzf "$3" -C "$D"; cp -cpR "$4/mods" "$4/libraries" "$D/"
    sed -i '' -e "s/^server-port=.*/server-port=$PORT/" -e 's/^server-ip=.*/server-ip=127.0.0.1/' "$D/server.properties"
    grep -q '^server-ip=127.0.0.1$' "$D/server.properties"
    cp "$(dirname "$0")/export-packdata.kubejs.js" "$D/kubejs/server_scripts/";;
  start)
    J="$(sed -n 's/^JAVA_BIN="${JAVA_BIN:-\(.*\)}"$/\1/p' "$D/start.command")"
    cd "$D"; rm -f logs/latest.log
    screen -dmS "$NAME" nice -n 5 "$J" -Xms1G -Xmx3G "@$(ls -d libraries/net/minecraftforge/forge/*/unix_args.txt)" nogui
    for _ in $(seq "${WAIT:-100}"); do grep -q ': Done (' logs/latest.log 2>/dev/null && { grep ': Done (' logs/latest.log | cut -c1-120; exit 0; }; sleep 1; done
    echo "まだ起動中"; exit 1;;
  stop)
    screen -S "$NAME" -p 0 -X stuff $'stop\r'
    for _ in $(seq 60); do screen -ls | grep -q "\.$NAME" || { echo 停止; exit 0; }; sleep 1; done; echo "止まらない"; exit 1;;
  cmd) shift 2; for c in "$@"; do screen -S "$NAME" -p 0 -X stuff "$c"$'\r'; sleep 0.3; done;;
  log) tail -n "${3:-20}" "$D/logs/latest.log";;
esac
