// age 解密（只支援 X25519 收件人；格式 age-encryption.org/v1），全部用 Node 內建的 crypto，在記憶體裡做。
// 用途：真實備份的隔離演練。私鑰只在經營者的電腦上讀進記憶體：不上傳、不印出、不寫檔。先用自己產生的測試金鑰驗證：node tools/rehearse/age.mjs --selftest
import crypto from 'node:crypto'
import { pathToFileURL } from 'node:url'
const b64 = (s) => Buffer.from(s, 'base64'), un = (b) => b.toString('base64').replace(/=+$/, '')
const CH = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l', GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3]
const poly = (v) => { let c = 1; for (const x of v) { const t = c >>> 25; c = ((c & 0x1ffffff) << 5) ^ x; for (let i = 0; i < 5; i++) if ((t >> i) & 1) c ^= GEN[i] } return c >>> 0 }
function bech(s) { // AGE-SECRET-KEY-1… → 32 位元組（錯誤訊息不帶內容）
    s = s.trim().toLowerCase(); const i = s.lastIndexOf('1'), hrp = s.slice(0, i), d = [...s.slice(i + 1)].map((c) => CH.indexOf(c))
    if (hrp !== 'age-secret-key-' || d.includes(-1) || poly([...[...hrp].map((c) => c.charCodeAt(0) >> 5), 0, ...[...hrp].map((c) => c.charCodeAt(0) & 31), ...d]) !== 1) throw new Error('私鑰格式不對')
    let a = 0, n = 0; const o = []; for (const x of d.slice(0, -6)) { a = (a << 5) | x; n += 5; if (n >= 8) { n -= 8; o.push((a >> n) & 255) } } return Buffer.from(o)
}
const hk = (k, salt, info, n = 32) => Buffer.from(crypto.hkdfSync('sha256', k, salt, info, n))
const priv = (raw) => crypto.createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b656e04220420', 'hex'), raw]), format: 'der', type: 'pkcs8' })
const pub = (raw) => crypto.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b656e032100', 'hex'), raw]), format: 'der', type: 'spki' })
const rawPub = (k) => crypto.createPublicKey(k).export({ format: 'der', type: 'spki' }).subarray(-32)
function open(key, nonce, ct) { const d = crypto.createDecipheriv('chacha20-poly1305', key, nonce, { authTagLength: 16 }); d.setAuthTag(ct.subarray(-16)); return Buffer.concat([d.update(ct.subarray(0, -16)), d.final()]) }
function seal(key, nonce, pt) { const c = crypto.createCipheriv('chacha20-poly1305', key, nonce, { authTagLength: 16 }); return Buffer.concat([c.update(pt), c.final(), c.getAuthTag()]) }
const nonceOf = (i, last) => { const n = Buffer.alloc(12); n.writeUInt32BE(i, 7); n[11] = last ? 1 : 0; return n }
const CHUNK = 65536
export function decrypt(file, keyText) {
    const line = keyText.split(/\r?\n/).find((l) => /^AGE-SECRET-KEY-1/i.test(l.trim())); if (!line) throw new Error('金鑰檔裡沒有 age 私鑰')
    const sk = priv(bech(line)), me = rawPub(sk), m = file.indexOf('\n---'), e = file.indexOf('\n', m + 1); if (m < 0 || e < 0) throw new Error('不是 age 檔案')
    const head = file.subarray(0, m + 4), mac = b64(file.subarray(m + 5, e).toString()), L = head.toString('latin1').split('\n'); if (L[0] !== 'age-encryption.org/v1') throw new Error('不支援的版本')
    let fk = null
    for (let i = 1; i < L.length; i++) { if (!L[i].startsWith('-> X25519 ')) continue
        const share = b64(L[i].slice(10)), body = b64(L[i + 1]), ss = crypto.diffieHellman({ privateKey: sk, publicKey: pub(share) })
        try { fk = open(hk(ss, Buffer.concat([share, me]), 'age-encryption.org/v1/X25519'), Buffer.alloc(12), body); break } catch (_) { } }
    if (!fk) throw new Error('這把私鑰解不開這個檔案')
    if (!crypto.timingSafeEqual(crypto.createHmac('sha256', hk(fk, Buffer.alloc(0), 'header')).update(head).digest(), mac)) throw new Error('檔頭驗證碼不符')
    const p = file.subarray(e + 1), k = hk(fk, p.subarray(0, 16), 'payload'), b = p.subarray(16), out = []
    for (let o = 0, i = 0; ; i++) { const c = b.subarray(o, o + CHUNK + 16); o += c.length; const last = o >= b.length; out.push(open(k, nonceOf(i, last), c)); if (last) break }
    return Buffer.concat(out)
}
export function encryptForTest(pt, pubRaw) { // 只給自我測試
    const e = crypto.generateKeyPairSync('x25519'), share = rawPub(e.privateKey), fk = crypto.randomBytes(16), ss = crypto.diffieHellman({ privateKey: e.privateKey, publicKey: pub(pubRaw) })
    const body = seal(hk(ss, Buffer.concat([share, pubRaw]), 'age-encryption.org/v1/X25519'), Buffer.alloc(12), fk), head = `age-encryption.org/v1\n-> X25519 ${un(share)}\n${un(body)}\n---`, n = crypto.randomBytes(16), k = hk(fk, n, 'payload'), out = []
    for (let o = 0, i = 0; ; i++) { const c = pt.subarray(o, o + CHUNK); o += c.length; const last = o >= pt.length; out.push(seal(k, nonceOf(i, last), c)); if (last) break }
    return Buffer.concat([Buffer.from(head + ' ' + un(crypto.createHmac('sha256', hk(fk, Buffer.alloc(0), 'header')).update(head).digest()) + '\n'), n, ...out])
}
function bechEnc(raw) { let a = 0, n = 0; const d = []; for (const x of raw) { a = (a << 8) | x; n += 8; while (n >= 5) { n -= 5; d.push((a >> n) & 31) } a &= (1 << n) - 1 } if (n) d.push((a << (5 - n)) & 31)
    const h = 'age-secret-key-', x = [...[...h].map((c) => c.charCodeAt(0) >> 5), 0, ...[...h].map((c) => c.charCodeAt(0) & 31)], p = poly([...x, ...d, 0, 0, 0, 0, 0, 0]) ^ 1; for (let i = 0; i < 6; i++) d.push((p >>> (5 * (5 - i))) & 31); return (h + '1' + d.map((i) => CH[i]).join('')).toUpperCase() }
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href && process.argv.includes('--selftest')) {
    let bad = 0
    for (const n of [0, 1, 65535, 65536, 65537, 131072, 300001]) { const raw = crypto.randomBytes(32), key = '# x\n' + bechEnc(raw) + '\n', pt = crypto.randomBytes(n), f = encryptForTest(pt, rawPub(priv(raw))); if (!decrypt(f, key).equals(pt)) { bad++; console.log('✗', n) }
        const g = Buffer.from(f); g[g.length - 1] ^= 1; let hit = false; try { decrypt(g, key) } catch (_) { hit = true } if (!hit) { bad++; console.log('✗ 竄改沒有被發現', n) }
        let w = false; try { decrypt(f, bechEnc(crypto.randomBytes(32))) } catch (_) { w = true } if (!w) { bad++; console.log('✗ 錯的私鑰', n) } }
    console.log(bad ? '✗ 失敗' : '✓ age 解密自我測試通過'); process.exit(bad ? 1 : 0)
}
