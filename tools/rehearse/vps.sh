#!/bin/bash
# 隔離測試台的資源群組與看門狗（在 VPS 上）。只建立執行期間的東西（/run、/root/olt），不改任何正式設定，不碰防火牆。
#   看門狗放在自己的分組（oltw.slice）：以前和正式服務同一組又限 15%，會把自己等 CPU 的時間算成正式服務在等（2026-12-29 實測 5% 裡有 4% 是它）。
#   vps.sh up <最長秒數> [強制停止秒]｜down｜status
set -eu
D=/root/olt; mkdir -p $D; chmod 700 $D
case $1 in
up) h=$(date -u +%H%M); [ "$h" -lt 1905 ] || [ "$h" -gt 2000 ] || { echo "每日備份時段，不執行"; exit 1; }
    printf '[Slice]\nCPUAccounting=yes\nCPUQuota=%s%%\nCPUWeight=1\nMemoryMax=2560M\nMemorySwapMax=0\nTasksMax=400\nIOWeight=1\n' "${OLT_CPU:-150}" > /run/systemd/system/olt.slice
    systemctl daemon-reload; systemctl start olt.slice; q=$(cat /sys/fs/cgroup/olt.slice/cpu.max); [ "${q%% *}" = "$(( ${OLT_CPU:-150} * 1000 ))" ] && [ "$(cat /sys/fs/cgroup/olt.slice/memory.max)" = 2684354560 ] || { echo "資源上限沒有生效（$q），不執行"; exit 1; }; systemctl stop olt-watch 2>/dev/null || true
    systemd-run -q --unit olt-watch --slice=oltw.slice --collect -p CPUQuota=40% python3 $D/watch.py $D/watch.log "$2" ${3:+--force-stop $3}
    sleep 2; systemctl is-active olt-watch; systemctl show olt.slice -p CPUQuotaPerSecUSec,CPUWeight,MemoryMax,TasksMax | tr '\n' ' '; echo ;;
down) systemctl stop olt-watch 2>/dev/null || true; ids=$(docker ps -aq --filter label=olt); [ -z "$ids" ] || docker rm -f -v $ids >/dev/null
    systemctl stop olt.slice 2>/dev/null || true; rm -f /run/systemd/system/olt.slice; systemctl daemon-reload; echo "剩餘測試容器 $(docker ps -aq --filter label=olt | wc -l)" ;;
status) systemctl is-active olt-watch || true; grep -a '^STOP\|^START\|^MAX' $D/watch.log | tail -n 3; tail -n 1 $D/watch.log ;;
esac
