#!/bin/sh
# oldland-limit 的隔離測試（在 VPS 上、這個目錄裡執行：sh test-limit.sh）。不碰正式的 mosquitto／Caddy／設定檔：
#   另開一個 ubuntu:26.04 容器（同版 mosquitto 2.0.22），用 oldland.conf 改成測試埠（19011／19013／11883）跑一份獨立的 broker，
#   再用 node:22-alpine 跑 test-limit.mjs 與 test-broker.mjs。每個情境 10～12 秒（LiveKit 在同一台，測試要短）。跑完刪掉容器。
#   這個目錄要有：oldland-limit.c、oldland.conf、oldland-game.acl、oldland-mon.acl、net.js（從 src/net.js 複製）、test-limit.mjs、test-broker.mjs。
set -eu
cd "$(dirname "$0")"
B=olt-broker
docker rm -f $B >/dev/null 2>&1 || true
trap 'docker rm -f $B olt-flood >/dev/null 2>&1 || true' EXIT

# 測試設定：和正式的 oldland.conf 相同，只換埠、路徑與記錄位置（摘要每 5 秒一行）
sed -e 's/^listener 9011 /listener 19011 /' -e 's/^listener 9013 /listener 19013 /' -e 's/^listener 1883 /listener 11883 /' \
	-e 's#/etc/mosquitto/#/t/#' -e 's#/usr/lib/oldland/oldland-limit.so#/t/oldland-limit.so#' \
	-e 's/^plugin_opt_tag \(.*\)$/plugin_opt_tag \1\nplugin_opt_log_interval 5/' oldland.conf > test-on.conf
printf 'log_dest file /tmp/mq.log\nlog_timestamp true\n' >> test-on.conf
grep -v -e '^plugin' test-on.conf > test-off.conf   # 對照組：沒有外掛（其他設定相同）
sed -e 's/^plugin_opt_log_interval 5$/plugin_opt_log_interval 5\nplugin_opt_global_msgs 100/' test-on.conf > test-fuse.conf # 保險絲測試：入口合計只給 100 則／秒

docker run -d --name $B --network host -v "$PWD":/t ubuntu:26.04 sleep 1200 >/dev/null
docker exec $B sh -c 'export DEBIAN_FRONTEND=noninteractive; apt-get update -qq >/dev/null && apt-get install -y -qq --no-install-recommends mosquitto mosquitto-dev libmosquitto-dev gcc libc6-dev >/dev/null; mosquitto -h | head -1'
docker exec $B sh -c 'cd /t && gcc -O2 -Wall -Wextra -fPIC -shared -o oldland-limit.so oldland-limit.c && sha256sum oldland-limit.so'
chmod 644 oldland-game.acl oldland-mon.acl

start() { # start <設定檔>
	docker exec $B sh -c 'pkill mosquitto; sleep 0.5; rm -f /tmp/mq.log; mosquitto -d -c /t/'"$1"'; sleep 1; pidof mosquitto'
}
cpu() { docker exec $B sh -c 'awk "{print \$14+\$15}" /proc/$(pidof mosquitto)/stat'; }
node() { docker run --rm --network host -v "$PWD":/t -w /t node:22-alpine node "$@"; }
run() { # run <名稱> <設定檔> <node 參數…>
	name=$1; conf=$2; shift 2
	start "$conf" >/dev/null
	c0=$(cpu); s0=$(date +%s.%N)
	case "$name" in flood-*) docker run -d --name olt-flood --network host -v "$PWD":/t -w /t node:22-alpine node test-limit.mjs flooder-${name#flood-} 10 >/dev/null ;; esac
	node "$@" || true
	if docker inspect olt-flood >/dev/null 2>&1; then docker wait olt-flood >/dev/null; docker logs olt-flood; docker rm olt-flood >/dev/null; fi
	c1=$(cpu); s1=$(date +%s.%N)
	echo "  [$name] mosquitto CPU $(awk -v a="$c0" -v b="$c1" -v t0="$s0" -v t1="$s1" 'BEGIN {printf "%.2f 秒（%.0f%% 單核，%.1f 秒內）", (b-a)/100, (b-a)/(t1-t0), t1-t0}')"
	docker exec $B sh -c 'grep -h "oldland-limit" /tmp/mq.log | tail -n 12' || true
}

echo "== 1. 正常流量：對照組（沒有外掛）"; run normal-off test-off.conf test-limit.mjs normal 12
echo "== 1. 正常流量：有外掛";             run normal-on  test-on.conf  test-limit.mjs normal 12
echo "== 2. 小訊息灌爆（有外掛）";          run flood-small test-on.conf test-limit.mjs flood-small 10
echo "== 3. 大訊息灌爆（有外掛）";          run flood-big   test-on.conf test-limit.mjs flood-big 10
echo "== 3b. 大廳保險絲（入口合計調成 100 則／秒；正常流量約 350 則／秒＝應該只送出約 3 成，broker 不受影響）"; run fuse test-fuse.conf test-limit.mjs normal 6
echo "== 4. 規則（retain、白名單、MQTT 5 屬性、超大封包標頭）"; run rules test-on.conf test-limit.mjs rules
echo "== 5. 既有的 broker 測試（test-broker.mjs，測試埠）"
start test-on.conf >/dev/null
docker run --rm --network host -e OLM_INT=19011 -e OLM_PUB=19013 -e OLM_MON=11883 -v "$PWD":/t -w /t node:22-alpine node test-broker.mjs || true
rm -f test-on.conf test-off.conf test-fuse.conf oldland-limit.so
