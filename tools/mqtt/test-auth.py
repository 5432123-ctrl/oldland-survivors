#!/usr/bin/env python3
# oldland-mqtt-auth.py 的測試：自己產生 ES256 金鑰簽憑證（不碰真的 Supabase 金鑰），檢查各種通過／拒絕情況，
# 再實際抓兩個專案公開的 JWKS（只讀公鑰）。在 VPS 上跑：python3 test-auth.py（同目錄要有 oldland-mqtt-auth.py）
import base64, importlib.util, json, os, sys, tempfile, time
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature

here = os.path.dirname(os.path.abspath(__file__))
cfg = {'int': {'ref': 'odnhsczwyzajolgubmgg', 'origins': ['https://5432123-ctrl.github.io'], 'dev': True},
       'pub': {'ref': 'hgtxlzpjnnsxakbiwycr', 'origins': ['https://play.oldland.tw']}}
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

# 實際抓公鑰（只讀）
spec2 = importlib.util.spec_from_file_location('olm2', os.path.join(here, 'oldland-mqtt-auth.py'))
olm2 = importlib.util.module_from_spec(spec2); spec2.loader.exec_module(olm2)
for env, c in cfg.items():
    ks = olm2.fetch_keys(c['ref'])
    ok(len(ks) >= 1, f'抓得到 {env} 專案的公鑰（{len(ks)} 把）')
os.unlink(tf.name)
print(f'{n - bad}/{n} 通過')
sys.exit(1 if bad else 0)
