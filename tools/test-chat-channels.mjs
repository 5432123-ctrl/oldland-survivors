// 聊天頻道與私訊（2026-12-19 Beta）的自動測試：src/social.js 的私訊加密（Node 的 WebCrypto，和瀏覽器同一份程式）＋ src/game.js 的靜態檢查。
//   node tools/test-chat-channels.mjs
// 驗證：
//   ① 金鑰交換：雙方用對方的 ECDH 公鑰導出同一把 AES-GCM 金鑰；第三人的金鑰解不開；竄改密文、換 iv → 解不開（回傳 null）
//   ② 私訊封包大小：60 字中文的完整簽章訊息加密後 < 960 字元（中繼的私訊頻道 w/<代號> 上限 1024 位元組）
//   ③ 用途前綴：世界頻道顯示前會丟掉 \x01 開頭的訊息；打字打不出控制字元（cleanText）；簽章文字長度在 shape 的 120 字內
//   ④ game.js：私訊只走 w/<代號>、隊伍只走團本房間；戰鬥中不呼叫 chat_who（私訊的金鑰交換也排隊到城鎮）
import fs from 'node:fs'
import vm from 'node:vm'
let pass = 0, fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('✓ ' + m) } else { fail++; console.log('✗ ' + m) } }
const ctx = { window: {}, crypto: globalThis.crypto, TextEncoder, TextDecoder, btoa, atob, Uint8Array, console }; ctx.window = ctx
vm.runInNewContext(fs.readFileSync(new URL('../src/social.js', import.meta.url), 'utf8'), ctx)
const S = ctx.OL_SOC
ok(S && S.genDh && S.dhKey && S.seal && S.unseal, 'src/social.js 有私訊加密工具')
const A = await S.genDh(), B = await S.genDh(), C = await S.genDh()
ok(typeof A.pub === 'string' && A.pub.length === 87, 'ECDH 公鑰（P-256 原始格式）是 87 字的 base64url')
const kAB = await S.dhKey(A.priv, B.pub), kBA = await S.dhKey(B.priv, A.pub), kCB = await S.dhKey(C.priv, B.pub)
const e = await S.seal(kAB, '你好，要不要一起去打王？')
ok((await S.unseal(kBA, e.iv, e.c)) === '你好，要不要一起去打王？', '① 對方用自己的私鑰＋我的公鑰解得開')
ok((await S.unseal(kCB, e.iv, e.c)) === null, '① 第三人的金鑰解不開')
const bad = e.c.slice(0, 10) + (e.c[10] === 'A' ? 'B' : 'A') + e.c.slice(11)
ok((await S.unseal(kBA, e.iv, bad)) === null, '① 竄改密文 → 解不開')
const e2 = await S.seal(kAB, 'x')
ok((await S.unseal(kBA, e2.iv, e.c)) === null, '① 換別的 iv → 解不開')
ok((await S.unseal(kBA, '!!', '??')) === null, '① 格式錯誤 → null，不丟例外')
ok(e.iv !== e2.iv, '① 每則訊息都用新的 iv')
// ② 大小
const key = await S.genKey(), nid = 'abcdefgh12345678'
const m = { v: 2, k: 'k0123456789abcde', i: 'zzzzzzzz12345678', t: Date.now(), m: '\x01d:' + nid + ':' + '測'.repeat(60) }
m.s = await S.sign(key.priv, 'prod', m)
ok(S.shape(m), '② 60 字中文的私訊（含前綴）符合聊天訊息格式（120 字內）')
const big = await S.seal(kAB, JSON.stringify(m)), pkt = JSON.stringify({ d: 2, k: m.k, iv: big.iv, c: big.c })
ok(big.c.length < 960 && Buffer.byteLength(pkt) < 1024, `② 加密後封包 ${Buffer.byteLength(pkt)} 位元組 < 1024（中繼上限）`)
const h = { v: 2, k: m.k, i: m.i, t: m.t, m: '\x01h:' + A.pub + ':' + nid }; h.s = await S.sign(key.priv, 'prod', h)
ok(S.shape(h) && Buffer.byteLength(JSON.stringify({ d: 1, h, r: 0 })) < 1024, '② 金鑰交換訊息符合格式、小於 1024 位元組')
// ③④ game.js 靜態檢查
const g = fs.readFileSync(new URL('../src/game.js', import.meta.url), 'utf8')
ok(/else if \(body\[0\] === '\\x01'\) return/.test(g), '③ 世界頻道丟掉 \\x01 開頭（隊伍、私訊、金鑰交換）的訊息')
{ const line = g.split('\n').find((l) => l.startsWith('const cleanText = ')); const cleanText = line && vm.runInNewContext(line.replace('const cleanText = ', '(') .replace(/\r$/, '') + ')'); ok(cleanText && cleanText('\x01d:abc:嗨', 60) === 'd:abc:嗨' && cleanText('\x01p:隊伍', 60) === 'p:隊伍', '③ cleanText 會拿掉控制字元（打字打不出隊伍、私訊的前綴）') }
ok(/NET\.c\.pub\('w\/' \+ to,/.test(g) && /NET\.c\.pub\('w\/' \+ P\.nid,/.test(g), '④ 私訊與金鑰交換只送到對方的 w/<代號>')
ok(/sealPub\(c, 'p', JSON\.stringify\(\{ c: m \}\)\)/.test(fs.readFileSync(new URL('../src/raid.js', import.meta.url), 'utf8')), '④ 隊伍聊天走團本房間頻道（房間金鑰簽章）')
{ const G = g.replace(/\r/g, ''), tick = G.slice(G.indexOf('function socTick('), G.indexOf('function skEnsure('))
  ok(/dmTick\(now\)\n    if \(BATTLE_ST\[state\]\) \{ whoParty\(\); return \}/.test(tick) && !/whoFlush\(\)\n/.test(tick.slice(0, tick.indexOf('whoParty'))), '④ socTick：戰鬥中只做私訊逾時與隊伍查詢（whoParty），其他查詢等回城')
  const wp = G.slice(G.indexOf('function whoParty('), G.indexOf('function whoNeed('))
  ok(/8 - WHO\.pn/.test(wp) && /RAID\.B\.tk/.test(wp) && /now - WHO\.t < 1200/.test(wp), '⑤ 戰鬥中的查詢只給團本房間的隊伍訊息：每場最多 8 把金鑰、間隔 1.2 秒、離開團本就清掉')
  ok(/if \(m\.via === 'p' && BATTLE_ST\[state\] && partyOn\(\)\) \{ WHO\.pq\.add\(m\.k\)/.test(G), '⑤ 只有隊伍（via p）的陌生金鑰會在戰鬥中查；世界頻道、私訊照舊等回城')
  ok(/if \(r\.imp \|\| r\.fb\) return true/.test(G) && (G.slice(G.indexOf('function sendChat('), G.indexOf('// ── 社群安全')).match(/chatLine\('warn'/g) || []).length === 0, '⑥ 送出失敗的提示（chFb）在每個分頁都看得到')
  const ds = G.slice(G.indexOf('function dmSend('), G.indexOf('async function dmFlush('))
  ok(/socBlocked\(vid\)/.test(ds) && /if \(!o && !\(P\.hid && P\.nid && P\.key\)\) return no\(/.test(ds), '⑥ 私訊：封鎖中、對方不在線上都不送，並說明原因（例外：隱身中的 GM 先私訊過我，可以回覆）') }
{ const sch = fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8'), pt = fs.readFileSync(new URL('../supabase/patch-chat-dm.sql', import.meta.url), 'utf8')
  const fn = (t) => t.replace(/\r/g, '').slice(t.replace(/\r/g, '').indexOf('create or replace function public.chat_report'), t.replace(/\r/g, '').indexOf('end $$;', t.replace(/\r/g, '').indexOf('create or replace function public.chat_report')) + 7)
  ok(fn(sch) === fn(pt) && /char_length\(m ->> 'm'\) > 100/.test(fn(pt)), '⑦ 檢舉證據上限 100 字（私訊前綴＋60 字）：patch-chat-dm.sql 與 schema.sql 相同') }
{ const gm = fs.readFileSync(new URL('../src/gm-ops.js', import.meta.url), 'utf8'), line = gm.split('\n').find((l) => l.startsWith('const chEvText = ')), f = line && vm.runInNewContext('(' + line.replace('const chEvText = ', '').replace(/\r$/, '') + ')')
  ok(f && f('\x01d:n432mo3c:你好') === '［私訊］你好' && f('\x01p:集合') === '［隊伍］集合' && f('世界') === '世界', '⑦ GM 檢舉證據把私訊、隊伍的前綴顯示成標籤') }
console.log(`\n${pass}/${pass + fail} 通過`); process.exit(fail ? 1 : 0)
