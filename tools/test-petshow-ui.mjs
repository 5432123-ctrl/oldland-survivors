// 別人看得到寵物（T-PETSHOW）的雙用戶端測試：兩個真正的遊戲頁＋PGlite，只連 localhost；大廳封包由這支程式在兩頁之間原樣轉送（代替 MQTT）。
//   node tools/test-petshow-ui.mjs [--port 位移] [--shots 資料夾]
import fs from 'node:fs'
import path from 'node:path'
import { evaluate } from './cdp.mjs'
import { boot, sleep } from './page-boot.mjs'
const argv = process.argv.slice(2), opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : d }, O = +opt('port', 70), SHOTS = opt('shots', '')
let kA = () => { }, kB = () => { }, bad = 0; const ok = (v, t, x) => { console.log((v ? '  ✓ ' : '  ✗ ') + t + (v && !argv.includes('-v') || x === undefined ? '' : '　' + JSON.stringify(x))); if (!v) bad++ }
const SQL = (q) => fetch(`http://localhost:${54371 + O}/__sql`, { method: 'POST', body: JSON.stringify({ q }) }).then((r) => r.json())
let on = true, bytes = 0, pk = 0, last = ''
try {
    const A = await boot({ port: O, limit: 240000, name: '寵物甲' }); kA = A.kill
    const B = await boot({ port: O + 1, share: O, limit: 200000, name: '寵物乙', cls: 'mage' }); kB = B.kill
    const a = (x) => evaluate(A.c, x), b = (x) => evaluate(B.c, x)
    await SQL(`insert into public.game_config (k, v) values ('spec', '{"key": "test-key"}'::jsonb) on conflict (k) do update set v = excluded.v`)
    await SQL(`insert into public.pets (user_id, env, k, src) select p.id, 'prod', x, 'xmas' from public.profiles p, unnest(array['xp_ginger', 'xp_snow', 'xp_deer', 'xp_star']) x`)
    for (const e of [a, b]) await e(`(() => { const g = window.__game; window.__out = []; window.__err = []; window.__rpc = []; addEventListener('error', (e) => __err.push(e.message)); g.Q.dlg = false; g.save.q = Object.assign(g.save.q || {}, { done: 1, old: 1 }); document.querySelectorAll('.qtip,.tipcard').forEach((e) => e.remove())
        const f = window.fetch; window.fetch = function (u) { const m = /rpc\\/(\\w+)/.exec(String(u && u.url || u)); if (m) __rpc.push(m[1]); return f.apply(this, arguments) }
        try { g.NET.c && g.NET.c.close() } catch (_) { } g.NET.c = { online: true, conn: 1000 + Math.floor(Math.random() * 9e5), pub: (s, m) => __out.push([s, String(m)]), close() { }, sub() { }, unsub() { }, wake() { } }; return 1 })()`)
    // B 進村之前就帶著寵物（一般玩家的順序）：名片先到、名字後查到，A 也要看得到。之後收回，再測其他情況
    await b(`(async () => { const X = window.__game.XMAS.X, r = await window.OLAccount.rpc('pet_set', { p_k: 'xp_deer' }); X.pets = r.pets; X.pet = null; return 1 })()`)
    // 轉送：兩邊發的大廳封包原樣交給對方的 netMsg
    ;(async () => { while (on) { try { for (const [f, t] of [[a, b], [b, a]]) { const l = await f('__out.splice(0)'); if (l.length) { for (const [s, m] of l) if (f === a && s.startsWith('p/') && /^[CN]\d+\[/.test(m)) { bytes += m.length; pk++; last = m.replace(/^[CN]\d+/, '') } await t(`(() => { const e = new TextEncoder(); for (const [s, m] of ${JSON.stringify(l)}) window.__game.netMsg(s, e.encode(m)); return 1 })()`) } } } catch (_) { } await sleep(60) } })()
    const until = async (f, x, t, ms = 20000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await f(x).catch(() => 0)) { ok(true, `${t}（${((Date.now() - t0) / 1000).toFixed(1)} 秒）`); return true } await sleep(80) } ok(false, t, await f(`[...window.__game.NET.others.values()].map((o) => ({ n: o.name, k: o.kid, pt: o.ptC, key: o.ptK, x: o.x }))`)); return false }
    const see = (k) => `(() => { const o = [...window.__game.NET.others.values()][0]; return !!o && !!o.ptG && o.ptC === '${k}' && window.__game.XMAS.PV.draws === 1 })()`
    const none = `(() => { const o = [...window.__game.NET.others.values()][0]; return !!o && o.name !== undefined && window.__game.XMAS.PV.draws === 0 })()`
    const shot = async (c, n) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); const r = await c.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, n + '.png'), Buffer.from(r.data, 'base64')) }
    const setPet = (e, k) => e(`(async () => { const X = window.__game.XMAS.X; const r = await window.OLAccount.rpc('pet_set', { p_k: ${k ? `'${k}'` : 'null'} }); X.pets = r.pets; X.pet = null; return r.pets.tok })()`)
    for (const [e, x] of [[a, 900], [b, 1010]]) await e(`(() => { const p = window.__game.T.p; p.x = ${x}; p.y = 780; return window.__game.XMAS.poll(true) })()`)
    await until(b, `[...window.__game.NET.others.values()].some((o) => o.name === '寵物甲')`, 'B 看得到 A（名字由伺服器登記核對）', 60000); await until(b, none, 'A 沒帶寵物：B 不畫寵物')
    await until(a, see('xp_deer'), 'B 進村前就帶著寵物：A 查到名字後看得到'); await setPet(b, null); await until(a, none, 'B 收回：A 畫面消失')
    let r; const base = last.length
    { const k = await setPet(a, 'xp_ginger'); ok(/^[0-9a-f]{16}$/.test(k), 'A 帶上寵物：伺服器給憑證', k) } if (!await until(b, see('xp_ginger'), 'A 帶上薑餅小兵：B 看得到', 8000)) throw new Error('看不到，後面不測：' + last + JSON.stringify(await a('window.__game.XMAS.X.pets')) + await a('window.__err.join()')); ok(JSON.parse(last).length === 33, `封包只多一欄：${base} → ${last.length} 位元組`)
    await setPet(b, 'xp_deer'); await until(a, see('xp_deer'), 'B 帶上小馴鹿：A 看得到（雙向）')
    await sleep(1200); await shot(B.c, '1-一般模式-B看A')
    const pos = `(() => { const o = [...window.__game.NET.others.values()][0], P = o.ptG && o.ptG.P; return P && { ox: o.x, oy: o.y, x: P.x, y: P.y, hop: P.hop, dir: P.dir, w: o.ptG.O.t.w } })()`
    const size = await b(pos), mine = await b(`window.__game.XMAS.X.petO.t.w`); ok(Math.abs(size.w - 44 * 0.7) < 0.01 && mine === 44, '村莊尺寸：薑餅小兵 70%（44 → 30.8），小馴鹿維持 44', { size, mine })
    // 稱號（a[30]、a[31]）和寵物（a[32]）各在自己的欄位
    r = await a(`(() => { const g = window.__game, T = g.PVP.T, o = [T.on, T.code, T.tok]; T.on = true; T.code = 'x_test'; T.tok = 'b'.repeat(16); const v = [[], [0, '', 0, '', 0, '', 'k', 5]].map((t) => { const z = g.XMAS.pkt(g.PVP.pkt(t)); return [z.length, z[10], z[11], z[12]] }); [T.on, T.code, T.tok] = o; return v })()`); ok(r.every((z) => z[0] === 13 && z[1] === 'x_test' && z[2] === 'b'.repeat(16) && /^1[0-9a-f]{16}$/.test(z[3])), '同時佩戴稱號：稱號與寵物都在正確的欄位', r)
    // 走動：A 往右下走 1.5 秒，看 B 畫面的寵物
    let mv = 0, far = 0, dirs = new Set(); await a(`(() => { const p = window.__game.T.p; let n = 0; const go = setInterval(() => { p.x += 7; p.y += 3; p.dir = 3; p.moving = true; if (++n > 45) { clearInterval(go); p.moving = false } }, 33); return 1 })()`)
    for (let i = 0; i < 16; i++) { await sleep(90); const q = await b(pos); if (q && q.hop > 0) { mv++; dirs.add(q.dir) } if (q) far = Math.max(far, Math.hypot(q.x - q.ox, q.y - q.oy)) }
    await sleep(1500); let st = await b(pos); for (let i = 0; i < 40 && (st.hop || await a('window.__game.T.p.moving')); i++) { await sleep(150); st = await b(pos) } ok(mv >= 6 && far < 160, `A 走動：B 畫面的寵物跟著跳動前進（${mv}/16 次取樣在移動、最遠離主人 ${far.toFixed(0)} px）`, [...dirs]); ok(st.hop === 0 && Math.hypot(st.x - st.ox, st.y - st.oy) < 60, 'A 停下：寵物回到主人旁邊待機', st)
    await setPet(a, 'xp_star'); await until(b, see('xp_star'), 'A 更換成聖夜星靈：B 跟著換')
    // 節能（畫質：流暢）
    const gen0 = await b(`window.__game.XMAS.PV.n`)
    const q = (v) => b(`new Promise((r) => { window.__game.setPut('q', '${v}'); requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => { const X = window.__game.XMAS, o = [...window.__game.NET.others.values()][0]; r({ others: X.PV.draws, g: !!o.ptG, own: X.X.pet && X.X.pet.x != null, use: X.X.pets.use }) }))) })`)
    r = await q('fast'); ok(r.others === 0 && !r.g && r.own && r.use === 'xp_deer', 'B 切到流暢：3 幀內別人的寵物消失，自己的還在', r); await sleep(500); await shot(B.c, '2-節能模式-B看A')
    await sleep(600); ok(await a(see('xp_deer')), 'B 開節能時，A 仍看得到 B 的寵物')
    await setPet(a, 'xp_ginger'); await sleep(2500); ok(await b(`window.__game.XMAS.PV.n`) === gen0, '節能中：別人的寵物不發核對請求')
    r = await q('high'); await until(b, see('xp_ginger'), 'B 關閉節能：別人的寵物恢復（不用重新登入）')
    // 收回、暫離、離線
    await setPet(a, null); await until(b, none, 'A 收回寵物：B 畫面消失', 5000); await setPet(a, 'xp_ginger'); await until(b, see('xp_ginger'), 'A 再帶上：B 恢復')
    // 偽造：沒有憑證、別人的憑證
    await b(`(() => { const g = window.__game, o = [...g.NET.others.values()][0], e = new TextEncoder(), a = ${JSON.stringify(last)}, z = JSON.parse(a); z[32] = '4' + 'a'.repeat(16); g.netMsg('p/' + o.id, e.encode('C' + o.ver + JSON.stringify(z))); return 1 })()`); await sleep(60); ok(await b(`window.__game.XMAS.PV.draws`) === 0, '亂填的憑證：不顯示'); await until(b, see('xp_ginger'), '本人下一次心跳（15 秒內）就更正回來', 30000)
    // 團本、世界 BOSS 隊友、觀戰的繪製（用同一份核對結果；戰鬥中不發請求）
    const n0 = await b(`window.__rpc.filter((x) => x === 'pet_show_ok').length`)
    await b(`(() => { const g = window.__game; g.start(0, 0); return 1 })()`); await B.until(`window.__game.gstate === 'play'`)
    r = await b(`(() => { const g = window.__game, X = g.XMAS, P = CanvasRenderingContext2D.prototype, o0 = P.drawImage, G = g.G, w = []; P.drawImage = function (...z) { if (z[0] === X.X.petIm) w.push(Math.round(z[7] * 10) / 10); return o0.apply(this, z) }
        const one = (f) => { w.length = 0; f(); return w.slice() }, m = { cls: 'knight', name: '寵物甲', x: G.p.x + 60, y: G.p.y, dir: 4 }, out = {}
        try { out.mate = one(() => X.mate(m)); out.down = one(() => X.mate({ ...m, ptB: null, down: true })); out.far = one(() => X.mate({ ...m, ptB: null, lod: 1 })); out.none = one(() => X.mate({ ...m, ptB: null, name: '路人' })); out.obj = one(() => X.mate({ k: 7, ob: 'rock', x: 0, y: 0 })); out.own = one(() => X.battle(G.p)); g.setPut('q', 'fast'); out.eco = one(() => X.mate(m)); out.ecoOwn = one(() => X.battle(G.p)) } finally { P.drawImage = o0; g.setPut('q', 'high') } return out })()`)
    ok(r.mate[0] === 30.2 && !r.down.length && !r.far.length && !r.none.length && !r.obj.length && r.own[0] === 43.2 && !r.eco.length && r.ecoOwn.length === 1, '戰場隊友：薑餅小兵 70%（43.2 → 30.2）；倒地、簡化身影、沒帶寵物的不畫；節能只剩自己的', r)
    await sleep(2500); ok(await b(`window.__rpc.filter((x) => x === 'pet_show_ok').length`) === n0, '戰鬥中沒有發出核對請求')
    await b(`(() => { window.__game.enterTown(true); return 1 })()`); await B.until(`window.__game.gstate === 'town'`); await b(`(() => { const p = window.__game.T.p; p.x = 1010; p.y = 780; return 1 })()`); await until(b, see('xp_ginger'), 'B 回村莊：馬上又看得到')
    // 離線：暫離（半透明）→ 真的離開
    await a(`(() => { const g = window.__game, c = g.NET.c, id = g.NET.id; c.pub('p/' + id, 'A' + c.conn); g.NET.c = { ...c, online: false }; window.__leave = () => __out.push(['p/' + id, '']); return 1 })()`)
    await until(b, `(() => { const o = [...window.__game.NET.others.values()][0]; return o && o.afk && o.ptG && o.ptG.O.t.al === 0.5 })()`, 'A 暫離：寵物跟著主人半透明'); await a('__leave()')
    await until(b, `window.__game.NET.others.size === 0 && window.__game.XMAS.PV.draws === 0`, 'A 離線：B 畫面的人與寵物一起消失', 5000)
    const w = await b(`window.__rpc.filter((x) => x === 'pet_show_ok').length`); console.log(`  · B 全程核對請求 ${w} 次；A 送出 ${pk} 張名片、平均 ${(bytes / pk).toFixed(0)} 位元組`)
    for (const [e, n] of [[a, 'A'], [b, 'B']]) { const er = await e('__err'); ok(!er.length, `${n} 沒有程式錯誤`, er) }
} catch (e) { console.error(e); bad++ } finally { on = false; kA(); kB() }
console.log(bad ? `${bad} 項失敗` : '全部通過'); process.exit(bad ? 1 : 0)
