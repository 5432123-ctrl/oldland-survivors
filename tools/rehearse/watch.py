#!/usr/bin/env python3
# 隔離測試的看門狗（在 VPS 上跑，只讀狀態）。任何停止條件成立 → 立刻停掉所有 label=olt 的測試容器並結束。用法：watch.py <紀錄檔> <最長秒數> [--force-stop 秒：演練停止]
import sys, time, subprocess, json, os
LOG, MAX = sys.argv[1], int(sys.argv[2]); FORCE = int(sys.argv[4]) if len(sys.argv) > 4 else 0
CG = '/sys/fs/cgroup/'; f = open(LOG, 'a', buffering=1)
def sh(*a): return subprocess.run(a, capture_output=True, text=True).stdout.strip()
def rd(p):
    try: return open(p).read()
    except OSError: return ''
def usec(p):
    for l in rd(CG + p + '/cpu.stat').splitlines():
        if l.startswith('usage_usec'): return int(l.split()[1])
    return 0
def cpu():
    v = list(map(int, rd('/proc/stat').splitlines()[0].split()[1:9])); return sum(v), v[3] + v[4], v[7]
def avail(): return next(int(l.split()[1]) // 1024 for l in rd('/proc/meminfo').splitlines() if l.startswith('MemAvailable'))
def psi():
    r = rd(CG + 'system.slice/cpu.pressure'); return float(r.split('avg10=')[1].split()[0]) if 'avg10=' in r else 0.0
UN = ['mosquitto', 'caddy', 'oldland-mqtt-auth']
def prod():
    u = {x: sh('systemctl', 'show', '-p', 'MainPID,ActiveState', '--value', x).split() for x in UN}
    ids = [i for i in sh('docker', 'ps', '-aq').split() if i]; c = {}
    for x in json.loads(sh('docker', 'inspect', *ids) or '[]') if ids else []:
        if (x['Config'].get('Labels') or {}).get('olt'): continue
        if not (x['Name'].startswith('/oldland') or x['Name'].startswith('/n8n')): continue
        c[x['Name']] = [x['Id'][:12], x['State']['StartedAt'], x['State']['Running'], x['RestartCount']]
    return {'u': u, 'c': c}
def stop(why):
    ids = sh('docker', 'ps', '-q', '--filter', 'label=olt').split()
    t = time.time()
    if ids: subprocess.run(['docker', 'kill', *ids], capture_output=True)
    f.write(f"STOP {time.strftime('%T')} {why}；停掉 {len(ids)} 個測試容器，{time.time() - t:.1f} 秒\n"); sys.exit(0)
base = prod(); f.write(f"START {time.strftime('%FT%TZ', time.gmtime())} 正式服務 {len(base['u'])} 個單元、{len(base['c'])} 個容器；上限 {MAX} 秒\n")
S = {'mosq': 'system.slice/mosquitto.service', 'caddy': 'system.slice/caddy.service', 'olt': 'olt.slice', 'sys': 'system.slice'}
t0 = time.time(); a = {k: usec(p) for k, p in S.items()}; c0 = cpu(); ta = t0; hot = 0; k = 0; mx = dict(host=0, psi=0, mosq=0, caddy=0, mem=99999)
while True:
    time.sleep(1); k += 1; t = time.time(); b = {x: usec(p) for x, p in S.items()}; c1 = cpu(); d = (t - ta) * 1e4
    p = {x: (b[x] - a[x]) / d for x in S}; host = 100 * (1 - (c1[1] - c0[1]) / max(1, c1[0] - c0[0])); st = 100 * (c1[2] - c0[2]) / max(1, c1[0] - c0[0]); m = avail(); ps = psi(); a, c0, ta = b, c1, t
    hot = hot + 1 if host > 85 else 0
    for n, v in (('host', host), ('psi', ps), ('mosq', p['mosq']), ('caddy', p['caddy'])): mx[n] = max(mx[n], v)
    mx['mem'] = min(mx['mem'], m)
    f.write(f"{time.strftime('%T')} host={host:.0f}% steal={st:.0f}% olt={p['olt']:.0f}% mosq={p['mosq']:.1f}% caddy={p['caddy']:.1f}% psi={ps:.1f} avail={m}M\n")
    if FORCE and t - t0 > FORCE: stop('演練：強制觸發')
    if hot >= 3: stop('主機 CPU 連續 3 秒超過 85%')
    if m < 3000: stop('可用記憶體低於 3 GB')
    if p['mosq'] > 20 or p['caddy'] > 20: stop('正式 mosquitto／Caddy CPU 超過 20%')
    if ps > 20: stop('正式服務等 CPU 的時間超過 20%')
    if t - t0 > MAX: stop('時間上限')
    if k % 5 == 0:
        s = os.statvfs('/')
        if s.f_bavail * s.f_frsize < 20 << 30: stop('硬碟剩餘低於 20 GB')
        if prod() != base: stop('正式服務有變動')
        f.write('MAX ' + json.dumps({x: round(v, 1) for x, v in mx.items()}) + '\n')
