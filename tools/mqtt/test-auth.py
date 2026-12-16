#!/usr/bin/env python3
# oldland-mqtt-auth.py 的測試：自己產生 ES256 金鑰簽憑證（不碰真的 Supabase 金鑰），檢查各種通過／拒絕情況，
# 再實際抓兩個專案公開的 JWKS（只讀公鑰）。在 VPS 上跑：python3 test-auth.py（同目錄要有 oldland-mqtt-auth.py）
import base64, importlib.util, json, os, sys, tempfile, time
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature

here = os.path.dirname(os.path.abspath(__file__))
cfg = {'int': {'ref': 'odnhsczwyzajolgubmgg', 'origins': ['https://5432123-ctrl.github.io'], 'dev': True, 'key': 'sb_publishable_INT'},
       'pub': {'ref': 'hgtxlzpjnnsxakbiwycr', 'origins': ['https://play.oldland.tw']}}  # pub 沒有 key＝不做停權檢查（舊設定相容）
tf = tempfile.NamedTemporaryFile('w', suffix='.json', delete=False); json.dump(cfg, tf); tf.close()
os.environ['OLM_CONF'] = tf.name
spec = importlib.util.spec_from_file_location('olm', os.path.join(here, 'oldland-mqtt-auth.py'))
olm = importlib.util.module_from_spec(spec); spec.loader.exec_module(olm)

e = lambda b: base64.urlsafe_b64encode(b).rstrip(b'=').decode()
kA, kB = ec.generate_private_key(ec.SECP256R1()), ec.generate_private_key(ec.SECP256R1())
now = time.time()
olm.jwks['odnhsczwyzajolgubmgg'] = {'at': now, 'try': now, 'keys': {'kA': kA.public_key()}}
olm.jwks['hgtxlzpjnnsxakbiwycr'] = {'at': now, 'try': now, 'keys': {'kB': kB.public_key()}}


def tok(key, kid, ref, **over):
    h = {'alg': 'ES256', 'kid': kid, 'typ': 'JWT'}
    p = {'iss': f'https://{ref}.supabase.co/auth/v1', 'aud': 'authenticated', 'role': 'authenticated', 'sub': 'u1', 'exp': int(time.time()) + 3600}
    p.update(over)
    si = e(json.dumps(h).encode()) + '.' + e(json.dumps(p).encode())
    r, s = decode_dss_signature(key.sign(si.encode(), ec.ECDSA(hashes.SHA256())))
    return si + '.' + e(r.to_bytes(32, 'big') + s.to_bytes(32, 'big'))


n = bad = 0
def ok(cond, name, got=None):
    global n, bad
    n += 1
    if not cond: bad += 1
    print(('✓ ' if cond else '✗ ') + name + ('' if cond else f'  → {got}'))


I, P = 'odnhsczwyzajolgubmgg', 'hgtxlzpjnnsxakbiwycr'
olm.fetch_keys = (lambda f: (lambda ref, force=False: olm.jwks[ref]['keys']))(olm.fetch_keys)  # 不連網
ok(olm.verify('int', tok(kA, 'kA', I)) is None, '內測服憑證可以連內測服入口')
ok(olm.verify('pub', tok(kB, 'kB', P)) is None, '公開測試服憑證可以連公開測試服入口')
ok(olm.verify('pub', tok(kA, 'kA', I)) == 'kid', '內測服憑證不能連公開測試服入口', olm.verify('pub', tok(kA, 'kA', I)))
ok(olm.verify('int', tok(kB, 'kB', P)) == 'kid', '公開測試服憑證不能連內測服入口')
ok(olm.verify('pub', tok(kB, 'kB', I)) == 'iss', '發行者不是這個專案：拒絕')
ok(olm.verify('int', tok(kB, 'kA', I)) == 'sig', '簽章不對（別的金鑰簽的）：拒絕')
t = tok(kA, 'kA', I); hp, pl, sg = t.split('.')
forged = hp + '.' + e(json.dumps({**json.loads(olm.b64(pl)), 'sub': 'other'}).encode()) + '.' + sg
ok(olm.verify('int', forged) == 'sig', '竄改內容（換 sub）：拒絕')
ok(olm.verify('int', tok(kA, 'kA', I, exp=int(time.time()) - 120)) == 'exp', '過期的憑證：拒絕')
ok(olm.verify('int', tok(kA, 'kA', I, exp=int(time.time()) - 10)) is None, '剛過期 10 秒（時鐘誤差內）：通過')
ok(olm.verify('int', tok(kA, 'kA', I, role='anon', aud='anon')) == 'role', 'anon（publishable key 本身）不算登入：拒絕')
ok(olm.verify('int', tok(kA, 'kA', I, role='service_role')) == 'role', 'service_role：拒絕')
ok(olm.verify('int', tok(kA, 'kA', I, sub='')) == 'sub', '沒有 sub：拒絕')
none = e(b'{"alg":"none","kid":"kA"}') + '.' + pl + '.'
ok(olm.verify('int', none) in ('alg', 'fmt'), 'alg none：拒絕')
ok(olm.verify('int', '') == 'fmt' and olm.verify('int', 'a.b') == 'fmt' and olm.verify('int', 'x' * 5000) == 'fmt', '空白、格式錯、太長：拒絕')
ok(olm.verify('zzz', tok(kA, 'kA', I)) == 'env', '不存在的入口：拒絕')
ok(olm.origin_ok('int', 'https://5432123-ctrl.github.io') and olm.origin_ok('pub', 'https://play.oldland.tw'), '各環境自己的網站：通過')
ok(not olm.origin_ok('pub', 'https://5432123-ctrl.github.io') and not olm.origin_ok('int', 'https://play.oldland.tw'), '別的環境的網站：拒絕')
ok(olm.origin_ok('int', 'http://localhost:5273') and not olm.origin_ok('pub', 'http://localhost:5273'), '本機開發只能連內測服入口')
ok(not olm.origin_ok('int', None) and not olm.origin_ok('int', 'https://evil.example') and not olm.origin_ok('int', 'https://localhost'), '沒有來源、其他網站：拒絕')

# v1.18.5 T-A29：整段 HTTP（Caddy forward_auth 的樣子）＋假的 rpc/mqtt_ok：停權、快取、查不到放行、每帳號連線上限
import threading, urllib.request as ur, urllib.error
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
calls = []
mode = {'v': 'ok'}
class F(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_POST(self):
        self.rfile.read(int(self.headers.get('Content-Length') or 0))
        t = (self.headers.get('Authorization') or '')[7:]
        sub = json.loads(olm.b64(t.split('.')[1]))['sub']
        calls.append({'path': self.path, 'key': self.headers.get('apikey'), 'sub': sub, 'tok': t})
        if mode['v'] == '404': self.send_response(404); self.end_headers(); self.wfile.write(b'{}'); return
        if mode['v'] == 'slow': time.sleep(1.5)
        b = b'false' if sub.startswith('ban') else b'true'
        self.send_response(200); self.send_header('Content-Type', 'application/json'); self.send_header('Content-Length', str(len(b))); self.end_headers(); self.wfile.write(b)
fs = ThreadingHTTPServer(('127.0.0.1', 0), F); threading.Thread(target=fs.serve_forever, daemon=True).start()
olm.BAN_URL = f'http://127.0.0.1:{fs.server_port}/{{ref}}/rpc/mqtt_ok'
olm.BAN_TIMEOUT = 0.5
os_ = ThreadingHTTPServer(('127.0.0.1', 0), olm.H); threading.Thread(target=os_.serve_forever, daemon=True).start()
ipn = [0]
def get(env, t, origin=None, ip=None):
    ipn[0] += 1
    req = ur.Request(f'http://127.0.0.1:{os_.server_port}/check/{env}', headers={
        'Origin': origin or cfg[env]['origins'][0], 'X-Forwarded-Uri': f'/{env}?t={t}', 'X-Forwarded-For': ip or f'10.0.{ipn[0] // 250}.{ipn[0] % 250}'})
    try:
        with ur.urlopen(req, timeout=5) as r: return r.status
    except urllib.error.HTTPError as x: return x.code

c0 = len(calls); st = get('int', tok(kA, 'kA', I, sub='good1'))
ok(st == 204 and len(calls) == c0 + 1, '一般帳號：通過，問了一次停權', (st, len(calls) - c0))
ok(calls[-1]['path'] == f'/{I}/rpc/mqtt_ok' and calls[-1]['key'] == 'sb_publishable_INT' and calls[-1]['sub'] == 'good1', '停權檢查用該環境的專案與 publishable key、帶玩家自己的憑證', calls[-1] if calls else None)
st = get('int', tok(kA, 'kA', I, sub='good1'))
ok(st == 204 and len(calls) == c0 + 1, '1 分鐘內再連：用快取，不再問', (st, len(calls) - c0))
st = get('int', tok(kA, 'kA', I, sub='ban1'))
ok(st == 403, '停權帳號：403 擋下', st)
c1 = len(calls); st = get('int', tok(kA, 'kA', I, sub='ban1'))
ok(st == 403 and len(calls) == c1, '停權結果也快取（1 分鐘內不重問）', (st, len(calls) - c1))
olm.bans.clear(); mode['v'] = '404'; c1 = len(calls)
st1 = get('int', tok(kA, 'kA', I, sub='ban2')); st2 = get('int', tok(kA, 'kA', I, sub='ban2'))
ok(st1 == 204 and st2 == 204 and len(calls) == c1 + 2, '資料庫還沒有 mqtt_ok（404）：放行、不快取', (st1, st2, len(calls) - c1))
mode['v'] = 'slow'; t0 = time.time(); st = get('int', tok(kA, 'kA', I, sub='ban3')); dt = time.time() - t0
ok(st == 204 and dt < 1.2, f'停權檢查逾時：放行（{dt:.2f} 秒）', (st, dt))
mode['v'] = 'ok'
c1 = len(calls); st = get('pub', tok(kB, 'kB', P, sub='ban4'))
ok(st == 204 and len(calls) == c1, '設定沒有 key 的環境：不做停權檢查（舊設定照常）', (st, len(calls) - c1))
ok(get('int', tok(kA, 'kA', I, sub='good9'), origin='https://evil.example') == 403 and get('int', 'bad.tok.x') == 401, '來源與憑證檢查照舊（先於停權檢查）')
# 每帳號每分鐘新連線上限（不同 IP 也一樣算同一個帳號）
olm.SUB_RATE = 5; olm.subs.clear()
for _ in range(3):
    m0 = int(time.time() // 60)
    r = [get('int', tok(kA, 'kA', I, sub='spam1')) for _ in range(7)]
    if int(time.time() // 60) == m0: break
    olm.subs.clear()
ok(r[:5] == [204] * 5 and r[5:] == [429, 429], '同一帳號 1 分鐘第 6 條新連線起 429（換 IP 也一樣）', r)
ok(get('int', tok(kA, 'kA', I, sub='other1')) == 204, '別的帳號不受影響')
ok(olm.stat['deny'].get('subrate', 0) >= 2 and olm.stat['deny'].get('banned', 0) >= 1 and olm.stat['ban'].get('err', 0) >= 2, '統計：subrate、banned、ban err 都有記', olm.stat)
fs.shutdown(); os_.shutdown()

# 實際抓公鑰（只讀）
spec2 = importlib.util.spec_from_file_location('olm2', os.path.join(here, 'oldland-mqtt-auth.py'))
olm2 = importlib.util.module_from_spec(spec2); spec2.loader.exec_module(olm2)
for env, c in cfg.items():
    ks = olm2.fetch_keys(c['ref'])
    ok(len(ks) >= 1, f'抓得到 {env} 專案的公鑰（{len(ks)} 把）')
os.unlink(tf.name)
print(f'{n - bad}/{n} 通過')
sys.exit(1 if bad else 0)
