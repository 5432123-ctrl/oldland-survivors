#!/bin/sh
# 世界 BOSS 結算後的資料庫壓力測試台（T-W02）：VPS 上一個「隔離的」PostgreSQL 17 容器，資源限制接近 Supabase Free 方案的 Nano 規格
#   （--cpus 0.5、--memory 512m、shared_buffers 224MB、work_mem 2MB、max_connections 60，和線上公開測試服的設定一樣）。
#   不碰正式服務：只聽 127.0.0.1:15432；壓測程式在另一個容器（--cpus 0.5 --memory 256m）。
#   看門狗：主機 CPU（兩核合計）連續 3 秒 > 85%、或可用記憶體 < 1.5 GB → 立刻停掉測試台。
# 在 VPS 的 /root/lt-db（放 wb-db-load.mjs、本檔、supabase/schema.sql 與 loot.sql）：
#   sh wb-db-load.sh up            建測試資料庫、安裝 pg 模組、建 100 個測試角色
#   sh wb-db-load.sh run 20 old    跑一場（人數、old = 舊版同時領獎／new = 伺服器排隊錯峰）
#   sh wb-db-load.sh peak 100 flow 120   尖峰混合負載（peak-load.mjs；要 flow.js 放在同一個資料夾；NU=200 sh wb-db-load.sh up 建 200 個角色）
#   sh wb-db-load.sh down          刪除容器與資料
set -eu
cd "$(dirname "$0")"
PG=olt-pg; URL=postgres://postgres:lt@127.0.0.1:15432/postgres
drv() { docker run --rm --network host --cpus 0.5 --memory 256m -v "$(pwd)":/w -w /w node:22-alpine node wb-db-load.mjs --db $URL --sql /w/sql/ "$@"; }
watch() { # 背景看門狗：寫 stat.log；超標就停掉測試資料庫
	n=0; while docker inspect $PG >/dev/null 2>&1; do
		set -- $(head -1 /proc/stat); t1=$(( $2+$3+$4+$5+$6+$7+$8 )); i1=$5; sleep 1
		set -- $(head -1 /proc/stat); t2=$(( $2+$3+$4+$5+$6+$7+$8 )); i2=$5
		cpu=$(( 100 - 100 * (i2 - i1) / (t2 - t1 + 1) )); mem=$(awk '/MemAvailable/{print int($2/1024)}' /proc/meminfo)
		pgm=$(docker stats --no-stream --format '{{.MemUsage}} {{.CPUPerc}}' $PG 2>/dev/null || echo -)
		echo "$(date +%T) host_cpu ${cpu}% avail ${mem}MB pg $pgm" >> stat.log
		if [ "$cpu" -gt 85 ]; then n=$((n+1)); else n=0; fi
		if [ $n -ge 3 ] || [ "$mem" -lt 1500 ]; then echo "$(date +%T) 看門狗：主機負載過高，停止測試台" >> stat.log; docker stop $PG >/dev/null; fi
	done
}
case "${1:-}" in
up)
	docker rm -f -v $PG >/dev/null 2>&1 || true
	# SPEC=nano（預設，Free 方案）／small（Pro Small 2 GB：shared_buffers 640MB、work_mem 5MB、max_connections 90、effective_cache_size 1920MB，和線上公開測試服一樣）
	# small 的 CPU 只給 1 核（Supabase Small 是 2 核共用；VPS 也跑語音與中繼，不給滿），結果偏保守
	if [ "${SPEC:-nano}" = small ]; then CPU=1.0; MEM=2g; OPT="-c shared_buffers=640MB -c work_mem=5MB -c max_connections=90 -c effective_cache_size=1920MB -c maintenance_work_mem=128MB"
	else CPU=0.5; MEM=512m; OPT="-c shared_buffers=224MB -c work_mem=2MB -c max_connections=60 -c effective_cache_size=384MB"; fi
	docker run -d --name $PG --cpus $CPU --memory $MEM -p 127.0.0.1:15432:5432 -e POSTGRES_PASSWORD=lt postgres:17-alpine $OPT >/dev/null
	for i in $(seq 30); do docker exec $PG pg_isready -q && break; sleep 1; done; sleep 2
	[ -d node_modules/pg ] || docker run --rm -v "$(pwd)":/w -w /w node:22-alpine sh -c 'npm init -y >/dev/null && npm i pg@8 >/dev/null'
	: > stat.log; drv --setup ${NU:-100}; sh "$0" watch </dev/null >/dev/null 2>&1 & ;;
watch) watch ;;
run) drv --run "${2:-20}" --mode "${3:-old}" --pool "${4:-15}" ;;
peak) docker run --rm --network host --cpus 0.5 --memory 256m -v "$(pwd)":/w -w /w node:22-alpine node peak-load.mjs --db $URL --peak "${2:-50}" --mode "${3:-off}" --secs "${4:-120}" --pool "${5:-15}" ;;
steady) drv --steady "${2:-20}" --secs "${3:-180}" --every "${4:-10}" --pool "${5:-15}" ;;
down) docker rm -f -v $PG >/dev/null 2>&1 || true; echo 已刪除測試資料庫 ;;
*) echo "用法：[SPEC=small] sh wb-db-load.sh up | run <人數> <old|new> [連線池] | peak <人數> <off|flow> [秒] [連線池] | steady <人數> <秒> <每幾秒存檔> [連線池] | down"; exit 1 ;;
esac
