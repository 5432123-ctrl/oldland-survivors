#!/bin/bash
# town.sh <人數> <秒數> [其他 town-sync 參數]：在隔離空間裡跑虛擬玩家，量中繼與 HTTPS 各自的處理器用量
D=/root/olt; n=$1; s=$2; shift 2
docker run -d --name olt-bot --label olt=1 --cgroup-parent olt.slice --network container:olt-mq --cpus 1 --memory 1g -v $D/src:/a:ro node:22-alpine node /a/tools/loadtest/town-sync.mjs --ext --tls --port 18443 --lobby town1 --n $n --sec $s "$@" >/dev/null
sleep $(( n / 25 > 3 ? n / 25 + 6 : 9 )); a=$(bash $D/mq.sh stat); sleep $(( s - 6 )); b=$(bash $D/mq.sh stat)
paste -d' ' <(echo "$a") <(echo "$b") | awk 'NF==8{c[$1]=$6-$2; t[$1]=$7-$3; m[$1]=$8} NF==2{d=($2-$1)/1000} END{for(i in c) printf "%s 處理器 %.1f%% 節流 %.1f%% 記憶體最高 %d MB　", i, 100*c[i]/d, 100*t[i]/d, m[i]/1048576; print ""}'
timeout 25 docker wait olt-bot >/dev/null; docker logs olt-bot 2>&1 | tail -n 1; docker rm -f -v olt-bot >/dev/null; docker logs --since 60s olt-mq 2>&1 | grep -i 'drop\|kick' | tail -n 2; grep -a '^MAX' $D/watch.log | tail -n 1; tail -n 1 $D/watch.log
