#!/bin/sh
# 壓力測試：VPS 上的「隔離中繼測試台」（要經營者核准才執行；不碰正式的 mosquitto／Caddy／LiveKit／設定檔，不重啟任何正式服務）。
#   一份獨立的 mosquitto 2.0.22（ubuntu:26.04 容器，同一份 oldland.conf＋oldland-limit 外掛，**正式模式**，只聽 127.0.0.1:19011）
#   ＋一個獨立的 Caddy 行程（主機上同一個 caddy 執行檔、獨立設定與憑證資料夾、admin 關閉；:18443，tls internal）。
#   資源上限：broker 容器 --cpus 0.8 --memory 768m；測試 Caddy 用 systemd-run CPUQuota=60% MemoryMax=300M。
#   看門狗：每秒取樣（測試 broker／測試 Caddy／正式 mosquitto／正式 Caddy／LiveKit 的 CPU、負載、記憶體、網卡流量）寫 stat.log；
#   主機 CPU（兩核合計）連續 3 秒 > 85%、或正式 mosquitto CPU > 40%、或可用記憶體 < 1.5 GB → 立刻停掉整個測試台（正式服務不受影響）。
#   （原本用負載平均 > 1.6，2026-12-17 實測會被測試容器的 CPU 上限節流灌高而誤停，改看實際 CPU。）
#
# 在 VPS 上、這個目錄（例 /root/lt，放 tools/mqtt 的 oldland-limit.c、oldland.conf、oldland-game.acl、oldland-mon.acl 與本檔）：
#   sh vps-stack.sh up [來源IP]   建立測試台；給來源 IP 時，ufw 只對那個 IP 開 18443（測試完 down 會關掉）
#   sh vps-stack.sh down          停掉並刪除容器、測試 Caddy、看門狗、防火牆規則
#   sh vps-stack.sh log           外掛摘要（drop／kick）與最近的取樣
set -eu
cd "$(dirname "$0")"
D=$(pwd); B=olt-lt; CU=olt-caddy; WD=olt-watch
case "${1:-}" in
up)
	SRC=${2:-}
	docker rm -f -v $B >/dev/null 2>&1 || true
	sed -e 's/^listener 9011 .*/listener 19011 127.0.0.1/' -e '/^listener 9013 /,/^plugin_opt_tag pub/d' -e '/^listener 1883 /,$d' \
		-e 's#/etc/mosquitto/#/t/#' -e 's#/usr/lib/oldland/oldland-limit.so#/t/oldland-limit.so#' \
		-e 's/^plugin_opt_tag \(.*\)$/plugin_opt_tag lt\nplugin_opt_log_interval 10/' oldland.conf > lt.conf
	printf 'log_dest file /tmp/mq.log\nlog_timestamp true\nlistener 11884 127.0.0.1\nallow_anonymous true\nacl_file /t/oldland-mon.acl\n' >> lt.conf
	grep -q 'plugin_opt_mode' lt.conf && { echo "lt.conf 不應該有 observe"; exit 1; } || true
	chmod 644 oldland-game.acl oldland-mon.acl
	docker run -d --name $B --network host --cpus 0.8 --memory 768m -v "$D":/t ubuntu:26.04 sleep 14400 >/dev/null
	docker exec $B sh -c 'export DEBIAN_FRONTEND=noninteractive; apt-get update -qq >/dev/null && apt-get install -y -qq --no-install-recommends mosquitto libmosquitto-dev mosquitto-dev gcc libc6-dev >/dev/null; cd /t && gcc -O2 -fPIC -shared -o oldland-limit.so oldland-limit.c && mosquitto -d -c /t/lt.conf && sleep 1 && pidof mosquitto && grep oldland-limit /tmp/mq.log'
	mkdir -p "$D/caddy-data"
	cat > Caddyfile.lt <<EOF
{
	admin off
	storage file_system $D/caddy-data
	auto_https disable_redirects
	skip_install_trust
}
https://76.13.208.70:18443 {
	tls internal
	reverse_proxy 127.0.0.1:19011
}
EOF
	systemd-run --unit $CU --collect -p CPUQuota=60% -p MemoryMax=300M -E HOME="$D" -E XDG_DATA_HOME="$D/caddy-data" -E XDG_CONFIG_HOME="$D/caddy-data" /usr/bin/caddy run --config "$D/Caddyfile.lt" --adapter caddyfile
	sleep 2; systemctl is-active $CU
	[ -n "$SRC" ] && ufw allow from "$SRC" to any port 18443 proto tcp comment oldland-loadtest
	# 看門狗與取樣（每秒一行：時間 負載1 可用MB 測試broker% 測試caddy% 正式mosq% 正式caddy% livekit% eth0送出MB/s 收MB/s）
	cat > watch.sh <<'EOF'
#!/bin/sh
B=olt-lt
pid_of() { pidof "$1" 2>/dev/null | tr ' ' '\n' | head -1; }
tick() { awk '{print $14+$15}' /proc/$1/stat 2>/dev/null || echo 0; }
cg() { awk '/usage_usec/{print $2}' "$1/cpu.stat" 2>/dev/null || echo 0; }
LTM=$(pidof mosquitto | tr ' ' '\n' | while read p; do [ "$(cat /proc/$p/cgroup | grep -c docker)" -gt 0 ] && echo $p; done | head -1)
PM=$(pidof mosquitto | tr ' ' '\n' | while read p; do [ "$(cat /proc/$p/cgroup | grep -c docker)" -eq 0 ] && echo $p; done | head -1)
PC=$(systemctl show -p MainPID --value caddy); LK=$(docker inspect -f '{{.State.Pid}}' oldland-livekit 2>/dev/null)
CG=/sys/fs/cgroup/system.slice/olt-caddy.service
nb() { awk '/eth0:/{print $2, $10}' /proc/net/dev; }
# 主機 CPU（兩核合計，扣掉 idle 與 iowait）：負載平均會被測試容器的 CPU 上限「節流排隊」灌高（2026-12-17 實測 0.8 核用量時負載 1.3～1.7），所以停止條件改看實際 CPU
cpu() { awk '/^cpu /{print $2+$3+$4+$5+$6+$7+$8+$9, $5+$6}' /proc/stat; }
# 取樣間隔不一定剛好 1 秒（docker、awk 本身要時間）：一律除以實際經過的時間（奈秒）
a1=$(tick $LTM); a2=$(cg $CG); a3=$(tick $PM); a4=$(tick $PC); a5=$(tick $LK); set -- $(cpu); c0=$1; i0=$2; hot=0
set -- $(nb); r0=$1; t0=$2; n0=$(date +%s%N)
while sleep 1; do
	b1=$(tick $LTM); b2=$(cg $CG); b3=$(tick $PM); b4=$(tick $PC); b5=$(tick $LK); set -- $(nb); n1=$(date +%s%N); dn=$((n1-n0))
	l=$(cut -d' ' -f1 /proc/loadavg); m=$(awk '/MemAvailable/{print int($2/1024)}' /proc/meminfo)
	pct() { echo $(( $1 * 1000000000 / dn )); }
	set -- $(cpu); busy=$(( 100 - ( ($2-i0) * 100 / ($1-c0 > 0 ? $1-c0 : 1) ) )); c0=$1; i0=$2; [ $busy -gt 85 ] && hot=$((hot+1)) || hot=0
	set -- $(nb)
	pm=$(pct $((b3-a3)))
	echo "$(date -u +%T) cpu=${busy}% load=$l avail=${m}M lt_mosq=$(pct $((b1-a1)))% lt_caddy=$(( (b2-a2) * 100000 / dn ))% prod_mosq=${pm}% prod_caddy=$(pct $((b4-a4)))% livekit=$(pct $((b5-a5)))% tx=$(awk -v a=$t0 -v b=$2 -v d=$dn 'BEGIN{printf "%.2f",(b-a)/1048576/(d/1e9)}')MB/s rx=$(awk -v a=$r0 -v b=$1 -v d=$dn 'BEGIN{printf "%.2f",(b-a)/1048576/(d/1e9)}')MB/s"
	if [ $hot -ge 3 ] || [ $pm -gt 40 ] || [ $m -lt 1500 ]; then echo "ABORT cpu=${busy}% x$hot load=$l prod_mosq=$pm avail=$m"; docker stop -t 1 $B >/dev/null; systemctl stop olt-caddy; exit 0; fi
	a1=$b1; a2=$b2; a3=$b3; a4=$b4; a5=$b5; r0=$1; t0=$2; n0=$n1
done
EOF
	systemd-run --unit $WD --collect -p CPUQuota=5% sh -c "sh $D/watch.sh >> $D/stat.log 2>&1"
	echo "up: wss://76.13.208.70:18443/ (自簽憑證)  watchdog=$WD  log=$D/stat.log"
	;;
down)
	systemctl stop $WD $CU 2>/dev/null || true
	docker rm -f -v $B >/dev/null 2>&1 || true
	ufw status numbered | grep oldland-loadtest | sed -E 's/^\[ *([0-9]+)\].*/\1/' | sort -rn | while read n; do yes | ufw delete "$n" >/dev/null; done
	rm -rf caddy-data oldland-limit.so lt.conf Caddyfile.lt
	echo down; ufw status | grep -c 18443 || true
	;;
log)
	docker exec $B sh -c 'grep -h oldland-limit /tmp/mq.log | tail -n 20' 2>/dev/null || true
	tail -n 5 stat.log 2>/dev/null || true
	;;
*) echo "usage: up [來源IP] | down | log"; exit 1 ;;
esac
