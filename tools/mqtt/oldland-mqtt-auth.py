#!/usr/bin/env python3
# OLDLAND 自架 MQTT 的連線驗證（2026-12-16）。Caddy 的 forward_auth 在玩家建立 WebSocket 連線前先問這裡：
#   入口 /int、/pub … 各對應一個 Supabase 專案（auth.json）；玩家把登入憑證（Supabase access token）放在網址 ?t= 上。
#   這裡用該專案公開的 JWKS（ES256 公鑰）在本機驗證簽章、發行者、到期時間與角色，再確認網頁來源（Origin）是那個環境的網站。
#   通過回 204，Caddy 才把連線轉給 mosquitto 對應的 listener（各環境各自的 mount_point，互相看不到）。
# 不需要任何私密金鑰；不記錄憑證內容；同一個 IP 每分鐘最多 RATE 次嘗試（擋暴力連線）。
# v1.18.5 T-A29：同一個帳號（環境＋sub）每分鐘最多 SUB_RATE 條新連線（擋「斷了再連」刷額度）；
#   auth.json 有 key（該專案公開的 publishable key）時，再用玩家自己的憑證呼叫 rpc/mqtt_ok 問是否停權（結果快取 BAN_TTL 秒；
#   查不到、逾時或還沒套用資料庫函式＝放行，不因為這個檢查把所有人擋在外面）。
# 統計（通過／拒絕次數、原因）每分鐘寫到 /run/oldland-mqtt/auth.json，給 oldland-mqtt-mon.sh 讀。
import base64, json, os, sys, threading, time, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit, parse_qs

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature

CONF = os.environ.get('OLM_CONF', '/etc/oldland-mqtt/auth.json')
STATS = os.environ.get('OLM_STATS', '/run/oldland-mqtt/auth.json')
PORT = int(os.environ.get('OLM_PORT', '9100'))
RATE = int(os.environ.get('OLM_RATE', '30'))       # 每個 IP 每分鐘最多幾次連線嘗試
SUB_RATE = int(os.environ.get('OLM_SUB_RATE', '20'))  # 每個帳號每分鐘最多幾條新連線（用戶端斷線重連是 1、2、4、8、15 秒退避，正常一分鐘最多約 6 次）
BAN_TTL = int(os.environ.get('OLM_BAN_TTL', '60'))    # 停權檢查結果快取秒數
BAN_TIMEOUT = float(os.environ.get('OLM_BAN_TIMEOUT', '2'))  # 停權檢查逾時（秒）；逾時＝放行
BAN_URL = os.environ.get('OLM_BAN_URL', 'https://{ref}.supabase.co/rest/v1/rpc/mqtt_ok')  # 測試時換成本機假服務
SKEW = 30                                           # 時鐘誤差容許（秒）
JWKS_TTL = 600                                      # 公鑰快取 10 分鐘；遇到不認得的 kid 最多每 60 秒重抓一次

with open(CONF, encoding='utf-8') as f:
    ENVS = json.load(f)  # { "int": { "ref": "...", "origins": ["https://..."] , "dev": true }, ... }

lock = threading.Lock()
jwks = {}       # ref -> { 'at': t, 'try': t, 'keys': { kid: public_key } }
hits = {}       # ip -> [minute, count]
subs = {}       # (env, sub) -> [minute, count]
bans = {}       # (env, sub) -> (at, ok)
stat = {'ok': {}, 'deny': {}, 'ban': {}, 'since': int(time.time())}


def b64(s):
    return base64.urlsafe_b64decode(s + '=' * (-len(s) % 4))


def fetch_keys(ref, force=False):
    now = time.time()
    with lock:
        c = jwks.get(ref)
        if c and not force and now - c['at'] < JWKS_TTL:
            return c['keys']
        if c and force and now - c['try'] < 60:
            return c['keys']
        if c:
            c['try'] = now
    try:
        req = urllib.request.Request(f'https://{ref}.supabase.co/auth/v1/.well-known/jwks.json', headers={'User-Agent': 'oldland-mqtt-auth'})
        with urllib.request.urlopen(req, timeout=5) as r:
            data = json.load(r)
        keys = {}
        for k in data.get('keys', []):
            if k.get('kty') == 'EC' and k.get('crv') == 'P-256' and k.get('kid'):
                x, y = int.from_bytes(b64(k['x']), 'big'), int.from_bytes(b64(k['y']), 'big')
                keys[k['kid']] = ec.EllipticCurvePublicNumbers(x, y, ec.SECP256R1()).public_key()
        with lock:
            jwks[ref] = {'at': now, 'try': now, 'keys': keys}
        return keys
    except Exception as e:  # 抓不到：沿用舊的（有的話）
        print('jwks', ref, type(e).__name__, file=sys.stderr, flush=True)
        with lock:
            return (jwks.get(ref) or {}).get('keys', {})


def verify(env, tok):
    """回傳 None＝通過，否則回傳拒絕原因（短字串）。"""
    return verify_p(env, tok)[0]


def verify_p(env, tok):
    """回傳 (None, 憑證內容)＝通過，否則 (拒絕原因, None)。"""
    why, p = _verify(env, tok)
    return (why, None) if why else (None, p)


def _verify(env, tok):
    cfg = ENVS.get(env)
    if not cfg:
        return 'env', None
    parts = (tok or '').split('.')
    if len(parts) != 3 or len(tok) > 4096:
        return 'fmt', None
    try:
        h, p, sig = json.loads(b64(parts[0])), json.loads(b64(parts[1])), b64(parts[2])
    except Exception:
        return 'fmt', None
    if h.get('alg') != 'ES256' or len(sig) != 64:
        return 'alg', None
    keys = fetch_keys(cfg['ref'])
    k = keys.get(h.get('kid'))
    if k is None:
        k = fetch_keys(cfg['ref'], True).get(h.get('kid'))
    if k is None:
        return 'kid', None
    try:
        k.verify(encode_dss_signature(int.from_bytes(sig[:32], 'big'), int.from_bytes(sig[32:], 'big')),
                 (parts[0] + '.' + parts[1]).encode(), ec.ECDSA(hashes.SHA256()))
    except InvalidSignature:
        return 'sig', None
    now = time.time()
    if p.get('iss') != f"https://{cfg['ref']}.supabase.co/auth/v1":
        return 'iss', None
    aud = p.get('aud')
    if 'authenticated' not in (aud if isinstance(aud, list) else [aud]) or p.get('role') != 'authenticated':
        return 'role', None
    if not isinstance(p.get('exp'), (int, float)) or p['exp'] < now - SKEW:
        return 'exp', None
    if isinstance(p.get('nbf'), (int, float)) and p['nbf'] > now + SKEW:
        return 'nbf', None
    if not p.get('sub'):
        return 'sub', None
    return None, p


def origin_ok(env, origin):
    cfg = ENVS.get(env) or {}
    if origin in cfg.get('origins', []):
        return True
    if cfg.get('dev'):  # 本機開發（localhost／127.0.0.1 任何埠）
        u = urlsplit(origin or '')
        return u.scheme == 'http' and u.hostname in ('localhost', '127.0.0.1')
    return False


def sub_over(env, sub):
    """這個帳號這一分鐘的新連線數超過 SUB_RATE？（呼叫一次算一次）"""
    m = int(time.time() // 60)
    with lock:
        k = (env, sub)
        sm = subs.get(k)
        if not sm or sm[0] != m:
            sm = subs[k] = [m, 0]
            if len(subs) > 50000:
                for x in [x for x, v in subs.items() if v[0] != m]:
                    del subs[x]
        sm[1] += 1
        return sm[1] > SUB_RATE


def ban_ok(env, sub, tok):
    """True＝可以連線（沒停權、或查不到）；False＝伺服器說這個帳號停權。"""
    cfg = ENVS.get(env) or {}
    key = cfg.get('key')
    if not key:
        return True
    now = time.time()
    with lock:
        c = bans.get((env, sub))
        if c and now - c[0] < BAN_TTL:
            return c[1]
    ok = True
    try:
        req = urllib.request.Request(BAN_URL.format(ref=cfg['ref']), data=b'{}', method='POST', headers={
            'apikey': key, 'Authorization': 'Bearer ' + tok, 'Content-Type': 'application/json', 'User-Agent': 'oldland-mqtt-auth'})
        with urllib.request.urlopen(req, timeout=BAN_TIMEOUT) as r:
            ok = json.load(r) is not False
    except Exception as e:  # 逾時、函式還沒套用（404）、服務暫停：放行，不快取，下次再問
        count('ban', 'err')
        print('ban', env, type(e).__name__, file=sys.stderr, flush=True)
        return True
    with lock:
        bans[(env, sub)] = (now, ok)
        if len(bans) > 50000:
            for x in [x for x, v in bans.items() if now - v[0] >= BAN_TTL]:
                del bans[x]
    return ok


def count(kind, why):
    with lock:
        d = stat[kind]
        d[why] = d.get(why, 0) + 1


class H(BaseHTTPRequestHandler):
    server_version = 'oldland-mqtt-auth'
    sys_version = ''

    def log_message(self, *a):  # 不記錄每個請求（網址上有憑證）
        pass

    def reply(self, code):
        self.send_response(code)
        self.send_header('Content-Length', '0')
        self.end_headers()

    def do_GET(self):
        # Caddy：/check/<環境>；原本的網址在 X-Forwarded-Uri，真實 IP 在 X-Forwarded-For（Caddy 自己加的，取最後一個）
        env = self.path.split('?')[0].rstrip('/').split('/')[-1]
        if self.path.startswith('/health'):
            return self.reply(204)
        ip = (self.headers.get('X-Forwarded-For') or self.client_address[0]).split(',')[-1].strip()
        m = int(time.time() // 60)
        with lock:
            hm = hits.get(ip)
            if not hm or hm[0] != m:
                hm = hits[ip] = [m, 0]
                if len(hits) > 20000:
                    for k in [k for k, v in hits.items() if v[0] != m]:
                        del hits[k]
            hm[1] += 1
            over = hm[1] > RATE
        if over:
            count('deny', 'rate')
            return self.reply(429)
        if not origin_ok(env, self.headers.get('Origin')):
            count('deny', 'origin')
            return self.reply(403)
        q = parse_qs(urlsplit(self.headers.get('X-Forwarded-Uri') or '').query)
        tok = (q.get('t') or [''])[0]
        why, p = verify_p(env, tok)
        if why:
            count('deny', why)
            return self.reply(401)
        if sub_over(env, p['sub']):
            count('deny', 'subrate')
            return self.reply(429)
        if not ban_ok(env, p['sub'], tok):
            count('deny', 'banned')
            return self.reply(403)
        count('ok', env)
        return self.reply(204)


def dump():
    while True:
        time.sleep(60)
        try:
            with lock:
                s = json.dumps(dict(stat, at=int(time.time())))
            tmp = STATS + '.tmp'
            with open(tmp, 'w') as f:
                f.write(s)
            os.replace(tmp, STATS)
        except Exception as e:
            print('stats', type(e).__name__, file=sys.stderr, flush=True)


if __name__ == '__main__':
    if len(sys.argv) > 1 and sys.argv[1] == 'check':  # 自我檢查：抓得到每個環境的公鑰
        for e, c in ENVS.items():
            print(e, c['ref'], len(fetch_keys(c['ref'])), 'keys')
        sys.exit(0)
    for c in ENVS.values():
        fetch_keys(c['ref'])
    threading.Thread(target=dump, daemon=True).start()
    ThreadingHTTPServer.daemon_threads = True
    ThreadingHTTPServer.request_queue_size = 256  # 維護結束時大家同時重新連線
    ThreadingHTTPServer(('127.0.0.1', PORT), H).serve_forever()
