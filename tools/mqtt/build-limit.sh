#!/bin/sh
# 編譯 oldland-limit.so（mosquitto 流量保護外掛）。在 VPS 上、這個目錄裡執行：sh build-limit.sh
#   用一次性的 ubuntu:26.04 容器（和 VPS 同一版 Ubuntu，mosquitto-dev 和正式的 mosquitto 2.0.22 同版）編譯，主機不必裝編譯器；
#   容器跑完就刪掉。產出：同目錄的 oldland-limit.so（和 SHA-256）。安裝步驟見 README〈流量保護〉。
set -eu
cd "$(dirname "$0")"
docker run --rm -v "$PWD":/src -w /src ubuntu:26.04 sh -c '
	export DEBIAN_FRONTEND=noninteractive
	apt-get update -qq >/dev/null && apt-get install -y -qq --no-install-recommends gcc libc6-dev mosquitto-dev libmosquitto-dev >/dev/null
	gcc -O2 -Wall -Wextra -fPIC -shared -o oldland-limit.so oldland-limit.c
	echo "built with: $(dpkg-query -W -f="\${Package} \${Version}" mosquitto-dev)"'
sha256sum oldland-limit.so
