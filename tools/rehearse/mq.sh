#!/bin/bash
# 隔離的中繼測試台（在 VPS 上；先 vps.sh up）：新版外掛＋正式的 oldland.conf，全部在同一個沒有對外網路的空間裡。用法：mq.sh up｜stat｜down
set -eu
D=/root/olt; systemctl is-active -q olt-watch || { echo "看門狗沒有在跑，不執行"; exit 1; }
R="--label olt=1 --cgroup-parent olt.slice -v /usr:/usr:ro"
case $1 in
up) cd $D/mqtt
    sed -e 's/^listener 9011 .*/listener 19011 127.0.0.1/' -e '/^listener 9013 /,/^plugin_opt_tag pub/d' -e '/^listener 1883 /,$d' -e 's#/etc/mosquitto/#/t/#' -e 's#/usr/lib/oldland/oldland-limit.so#/t/oldland-limit.so#' \
        -e 's/^plugin_opt_tag .*$/plugin_opt_tag lt\nplugin_opt_log_interval 10/' oldland.conf > lt.conf; printf 'log_dest stdout\n' >> lt.conf; chmod 644 *; chmod 755 $D/mqtt
    printf '{\n\tadmin off\n\tauto_https disable_redirects\n\tskip_install_trust\n}\nhttps://localhost:18443 {\n\ttls internal\n\treverse_proxy 127.0.0.1:19011\n}\n' > Caddyfile.lt
    docker run -d --name olt-mq $R --network none --cpus 0.8 --memory 768m -v $D/mqtt:/t:ro ubuntu:26.04 /usr/sbin/mosquitto -c /t/lt.conf >/dev/null
    docker run -d --name olt-cd $R --network container:olt-mq --cpus 0.6 --memory 300m -e HOME=/tmp -v $D/mqtt:/t:ro ubuntu:26.04 /usr/bin/caddy run --config /t/Caddyfile.lt --adapter caddyfile >/dev/null
    sleep 3; docker ps --filter label=olt --format '{{.Names}} {{.Status}}'; docker logs olt-mq 2>&1 | tail -n 4; docker logs olt-cd 2>&1 | grep -c '"error"' || true ;;
stat) for c in olt-mq olt-cd; do g=/sys/fs/cgroup/olt.slice/docker-$(docker inspect -f '{{.Id}}' $c).scope; echo "$c $(awk '/usage_usec/{print $2}' $g/cpu.stat) $(awk '/throttled_usec/{print $2}' $g/cpu.stat) $(cat $g/memory.peak)"; done; date +%s%N ;;
down) docker rm -f -v olt-mq olt-cd >/dev/null ;;
esac
