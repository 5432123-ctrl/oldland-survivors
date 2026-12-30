// 紀念石碑的新位置、千里魔鏡只列手動戰鬥（2026-12-30）：PGlite＋本機中繼＋三個真正的遊戲頁（觀眾、手動出征、自動狩獵），只連本機。
//   node tools/test-stele-mirror.mjs [--shots 資料夾] [--old-viewer 舊版 game.js] [--old-hunter 舊版 game.js]　（新舊頁面混用時的相容檢查）
import fs from 'node:fs'
import path from 'node:path'
import { evaluate } from './cdp.mjs'
import { boot, sleep, ROOT } from './page-boot.mjs'
import { broker } from './mqtt-local.mjs'
import { stallSpot } from './stall-spot.mjs'
const argv = process.argv.slice(2), opt = (n) => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : '' }
const SHOTS = opt('shots'), OV = opt('old-viewer'), OH = opt('old-hunter'), B0 = +(process.env.OL_BASE || 0)
const DB = 54650 + B0, WEB = 5650 + B0, CDP = 9650 + B0, MQ = 9850 + B0, kills = []
let n = 0, bad = 0; const ok = (v, t, x) => { n++; if (!v) bad++; console.log((v ? '✓ ' : '✗ ') + t + (v || x === undefined ? '' : '　' + JSON.stringify(x).slice(0, 700))) }
const SQL = async (q) => { const r = await fetch(`http://localhost:${DB}/__sql`, { method: 'POST', body: JSON.stringify({ q }) }), j = await r.json(); if (!r.ok) throw new Error(JSON.stringify(j)); return j }
const mq = await broker(MQ, { rules: true })
const page = async (i, name, o = {}) => {
    const x = await boot({ ports: { db: DB, web: WEB, cdp: CDP + i }, share: i ? 0 : null, mq: MQ, name, limit: 280000, w: 1280, h: 720, ...o }); kills.push(x.kill)
    x.ev = (s) => evaluate(x.c, `(0, eval)(${JSON.stringify(s)})`)
    await x.ev(`(() => { const g = window.__game; window.__err = []; addEventListener('error', (e) => __err.push(e.message)); g.Q.dlg = false; g.save.q = Object.assign(g.save.q || {}, { done: 1, old: 1 }); document.querySelectorAll('.qtip,.tipcard').forEach((e) => e.remove())
        window.RPC = (f, a) => window.OLAccount.rpc(f, a).catch((e) => ({ err: String(e.message || e) })); return 1 })()`)
    return x
}
const wait = async (x, s, t, ms = 30000) => { const t0 = Date.now(); let v; while (Date.now() - t0 < ms) { v = await x.ev(s).catch(() => 0); if (v) { ok(true, t); return v } await sleep(150) } ok(false, t, await x.ev(`[...window.__game.NET.others.values()].map((o) => ({ n: o.name, st: o.st, ah: o.ah, sv: o.sv, rid: o.rid, t: o.t }))`)); return null }
const shot = async (x, f, w, h, mob) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); if (w) { await x.c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: !!mob }); await x.ev(`dispatchEvent(new Event('resize'))`); await sleep(900) } const r = await x.c.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, f + '.png'), Buffer.from(r.data, 'base64')) }
const key = (x, t, code) => x.c.send('Input.dispatchKeyEvent', { type: t, code, key: code.slice(-1).toLowerCase(), windowsVirtualKeyCode: code.charCodeAt(3) })
const hold = async (x, code, ms) => { await key(x, 'keyDown', code); await sleep(ms); await key(x, 'keyUp', code); await sleep(150) }
const at = (x, X, Y) => x.ev(`(() => { const p = window.__game.T.p; p.x = ${X}; p.y = ${Y}; return 1 })()`)
const pos = (x) => x.ev(`(() => { const T = window.__game.T; return { x: Math.round(T.p.x), y: Math.round(T.p.y), near: T.near && T.near.id } })()`)
try {
    const V = await page(0, '觀眾甲', { ...(OV ? { files: { 'game.js': OV } } : {}), before: async () => { for (const k of ['fin', 'vwheel', 'stall', 'hunt', 'awaken']) await SQL(`update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"all","beta":"all"}') where k = '${k}'`)
        await SQL(`insert into public.game_config (k, v) values ('spec', '{"key": "test-key"}'::jsonb) on conflict (k) do update set v = excluded.v`) } })

    // ── 一、石碑
    if (!OV) {
        await wait(V, 'window.__game.FIN.ready()', '紀念碑出現')
        const g = await V.ev(`(() => { const g = window.__game, S = g.FIN.STELE, q = g.POI.find((p) => p.id === 'stele'); return { S, q: { x: q.x, y: q.y, r: q.r, lx: q.lx, ly: q.ly },
            poi: g.POI.filter((p) => p.id !== 'stele').map((p) => ({ id: p.id, x: p.x, y: p.y, r: p.r, npc: p.k === 5 })), obj: g.TOWN_OBJ.map((o) => ({ img: o.img, x: o.x, y: o.y, r: o.t.r, w: o.t.w, h: o.t.h || o.t.w, ax: o.t.ax, ay: o.t.ay })), vw: { x: 1300, y: 660, r: 44 } } })()`), S = g.S
        ok(S.x > 1810 * 0.4 && S.x < 1810 * 0.6 && S.y < 1357 * 0.3, `在地圖中間上方（${S.x}, ${S.y}）`)
        ok(g.q.x === S.x && Math.abs(g.q.y - S.y) < 12 && g.q.lx === S.x && g.q.ly < S.y - S.ay, '互動點與名牌跟著石碑', g.q)
        const el = (ax, ay, bx, by) => Math.hypot(ax - bx, (ay - by) * 1.6)
        const gap = g.obj.filter((o) => o.r).map((o) => [o.img, Math.round(el(S.x, S.y, o.x, o.y) - S.r - o.r)]).concat([['小瑪莉', Math.round(el(S.x, S.y, g.vw.x, g.vw.y) - S.r - g.vw.r)]], g.poi.filter((p) => p.npc).map((p) => [p.id, Math.round(el(S.x, S.y, p.x, p.y) - S.r - 6)])).sort((a, b) => a[1] - b[1])
        ok(gap[0][1] >= 60, `碰撞範圍和所有設施、樹、路燈、NPC 之間走得過去（最近：${gap.slice(0, 4).map((z) => z.join(' ')).join('、')}）`, gap.slice(0, 5))
        const ov = g.poi.map((p) => [p.id, Math.round(Math.hypot(p.x - g.q.x, p.y - g.q.y) - p.r - g.q.r)]).sort((a, b) => a[1] - b[1])
        ok(ov[0][1] > 0, `互動範圍不和別人重疊（最近：${ov.slice(0, 3).map((z) => z.join(' ')).join('、')}）`, ov.slice(0, 4))
        const R = { x0: S.x - S.ax, x1: S.x - S.ax + S.w, y0: S.y - S.ay, y1: S.y - S.ay + S.h }, cfg0 = (await SQL(`select v from public.game_config where k = 'stall'`))[0].v, hit = cfg0.box.filter((b) => !(b[0] === 930 && b[1] === 212) && b[0] < R.x1 && b[2] > R.x0 && b[1] < R.y1 && b[3] > R.y0)
        ok(!hit.length, '圖不和建築、樹根、告示板、魔鏡、路燈、NPC 實際佔用的範圍重疊（用擺攤設定裡依圖量好的範圍；告示板的圖上方有 40 多像素透明）', hit)
        // 擺攤位置規則：伺服器與用戶端一致；石碑與正面不能擺、不踩在路上
        const cfg = (await SQL(`select v from public.game_config where k = 'stall'`))[0].v, sp = async (x, y) => (await SQL(`select public._stall_spot(${x}, ${y}, (select v from public.game_config where k = 'stall')) r`))[0].r
        const noStele = { ...cfg, rg: { ...cfg.rg }, box: cfg.box.filter((b) => b[0] !== 930 || b[1] !== 212) }; let diff = 0, road = 0
        ok(cfg.box.length === noStele.box.length + 1, '設定裡有石碑的保護範圍，而且只有一塊')
        for (let x = S.x - 48; x <= S.x + 48; x += 24) for (let y = S.y - 24; y <= S.y + 60; y += 12) if (stallSpot(x, y, noStele) === 'road') road++
        ok(road === 0, '石碑與正面都在草地上，沒有壓到村道')
        for (const [x, y] of [[S.x, S.y], [S.x, S.y + 40], [S.x - 60, S.y + 20], [S.x + 60, S.y - 20], [S.x - 110, S.y - 60], [S.x - 160, S.y - 40], [S.x + 150, S.y - 40], [950, 900], [950, 960]]) { const a = await sp(x, y), b = stallSpot(x, y, cfg); if (a !== b) diff++; if (Math.abs(x - S.x) <= 60 && y < 400) ok(a === 'view', `(${x}, ${y}) 不能擺攤`, a) }
        ok(diff === 0, '伺服器與用戶端的擺攤判斷一致')
        const up = fs.readFileSync(path.join(ROOT, 'supabase/schema.sql'), 'utf8').split('\n').find((l) => l.includes('[[930,212,1030,385]]') && l.startsWith('update')); await SQL(up); await SQL(up)
        ok((await SQL(`select jsonb_array_length(v -> 'box') n from public.game_config where k = 'stall'`))[0].n === cfg.box.length, '更新檔重複套用不會重複加')
        // 真的走過去：從廣場往上，穿過魔鏡與勇者榜中間，被石碑擋住，打開
        await at(V, S.x, 480); await hold(V, 'KeyW', 2600); let p = await pos(V)
        ok(p.near === 'stele' && p.y > S.y && p.y < S.y + 60, '從廣場往上走得到石碑正面，出現互動', p)
        await V.ev(`(window.__game.DN && (window.__game.DN.fix = 300), 1)`); await sleep(1200); await shot(V, '1-白天-1280', 1280, 720); await shot(V, '2-白天-1920', 1920, 1080)
        await V.ev('(window.__game.DN.fix = 860, 1)'); await sleep(900); await shot(V, '3-夜晚-1280', 1280, 720)
        for (const [d, t] of [[300, '白天'], [860, '夜晚']]) { await V.ev(`(window.__game.DN.fix = ${d}, 1)`); await sleep(700); await shot(V, `4-${t}-390x844`, 390, 844, true); await shot(V, `5-${t}-844x390`, 844, 390, true) }
        await V.ev('(window.__game.DN.fix = 300, 1)'); await shot(V, '6-復原', 1280, 720)
        await V.ev(`(document.activeElement && document.activeElement.blur(), 1)`); await key(V, 'keyDown', 'KeyE'); await key(V, 'keyUp', 'KeyE')
        await wait(V, `window.__game.FIN.isOpen()`, '按 E 打開紀念碑'); await wait(V, `!!document.querySelector('#fin .fcard canvas')`, '紀錄頁畫出紀念卡'); await shot(V, '7-紀念碑視窗')
        const tx = await V.ev(`(() => { const b = [...document.querySelectorAll('#fin .ftabs button')]; const t = b.map((z) => z.textContent); b[1].click(); return { t, pv: !!document.querySelector('#fin .fpv') } })()`); ok(tx.t.length === 2 && tx.pv, '紀錄與未來預告兩個分頁都在', tx)
        await V.ev('(window.__game.FIN.close(), 1)')
        // 繞一圈走得出來（後面沒有卡住的角落）
        await at(V, S.x, S.y - 40); await hold(V, 'KeyA', 700); await hold(V, 'KeyS', 900); p = await pos(V); ok(p.y > S.y + 30, '石碑後面走得出來', p)
        // 舊位置：直直走過去
        await at(V, 950, 930); await hold(V, 'KeyW', 700); p = await pos(V); ok(p.x === 950 && p.y < 850 && p.near !== 'stele', '舊位置是可以走過去的草地', p)
        for (const [x, y, id] of [[900, 462, 'mirror'], [1060, 462, 'board']]) { await at(V, x, y); await sleep(400); p = await pos(V); ok(p.near === id, `站在${id === 'mirror' ? '魔鏡' : '勇者榜'}前，互動還是它自己`, p) }
    }

    // ── 二、千里魔鏡
    const M = await page(1, '手動乙'), H = await page(2, '狩獵丙', { cls: 'mage', ...(OH ? { files: { 'game.js': OH } } : {}) })
    await SQL(`insert into public.run_firsts (user_id, dungeon, diff) select id, 'goblin', 0 from public.profiles on conflict do nothing`)
    await H.ev(`(async () => { const g = window.__game; (g.ACCT.firsts = g.ACCT.firsts || new Set()).add('goblin@0'); await g.HUNT.sync(true); return 1 })()`)
    const oth = (nm) => `[...window.__game.NET.others.values()].find((o) => o.name === '${nm}')`
    await at(V, 900, 470); await wait(V, `!!${oth('手動乙')} && !!${oth('狩獵丙')}`, '觀眾看得到另外兩人', 60000)
    await V.ev(`(window.__game.openMirror(), 1)`); let tx = await V.ev(`document.querySelector('#infoBody').innerText`)
    if (!OV) ok(/沒有可以觀看的戰鬥/.test(tx) && /自動狩獵/.test(tx), '沒有人出征：空名單的文字', tx)
    await H.ev('(window.__game.HUNT.start(), 1)'); await wait(H, `window.__game.gstate === 'play' && !!window.__game.G.run.id && window.__game.G.run.hunt === 1`, '丙開始自動狩獵', 40000)
    const rh = await H.ev('window.__game.G.run.id'); await H.ev('(window.__game.G.p.god = 1e9, 1)')
    await wait(V, `(() => { const o = ${oth('狩獵丙')}; return !!o && o.st === 1 && o.ah })()`, '觀眾看到丙是「自動狩獵中」，不是站在村裡'); await sleep(1500)
    const row = (nm) => V.ev(`[...document.querySelectorAll('#infoBody .mirrow')].some((r) => r.textContent.includes('${nm}'))`), oh = await V.ev(`(() => { const o = ${oth('狩獵丙')}; return { sv: o.sv, rid: o.rid } })()`)
    if (!OH) ok(!oh.sv && !oh.rid, '狩獵的名片不帶場次', oh); else ok(oh.rid === rh, '舊版狩獵頁仍帶場次（相容情境成立）', oh)
    if (!(OV && OH)) ok(!await row('狩獵丙'), '只有人在狩獵：名單是空的'); await shot(V, '8-魔鏡-只有狩獵')
    await M.ev(`(window.__game.start(0, 0), 1)`); await wait(M, `window.__game.gstate === 'play' && !!window.__game.G.run.id`, '乙手動出征'); const rm = await M.ev('window.__game.G.run.id'); await M.ev('(window.__game.G.p.god = 1e9, 1)')
    await wait(V, `[...document.querySelectorAll('#infoBody .mirrow')].some((r) => r.textContent.includes('手動乙'))`, '名單列出手動的乙'); ok(!await row('狩獵丙') || !!(OV && OH), '名單沒有狩獵的丙'); await shot(V, '9-魔鏡-手動一人')
    if (!OV) { await shot(V, '9b-魔鏡-390x844', 390, 844, true); await shot(V, '9c-復原', 1280, 720) }
    // 伺服器：以狩獵紀錄判斷
    let r = await V.ev(`RPC('spec_join', { p_run: '${rh}' })`); ok(r.ok === false && r.reason === 'hunt' && !r.k, '直接呼叫 spec_join：狩獵場次被拒（hunt），沒有金鑰', r)
    r = await V.ev(`RPC('spec_join', { p_run: '${rm}' })`); ok(r.ok === true && /^[0-9a-f]{64}$/.test(r.k), '手動場次照常發金鑰', r)
    r = await H.ev(`RPC('spec_join', { p_run: '${rh}' })`); ok(r.reason === 'self', '看自己仍是 self', r)
    // 就算硬按觀戰（名單上殘留、改過的頁面）：看到原因
    if (!OV) { await V.ev(`(window.__game.specJoin({ id: 'x', rid: '${rh}', name: '狩獵丙' }), 1)`); await wait(V, `document.querySelector('#chatLog').textContent.includes('只能觀看親自出征的戰鬥')`, '被拒絕時寫出原因') }
    // 中途接手操作：仍是狩獵場次
    await H.ev('(window.__game.HUNT.takeover ? window.__game.HUNT.takeover() : (window.__game.HUNT.HN.ai = false), 1)'); await wait(V, `(() => { const o = ${oth('狩獵丙')}; return !!o && !o.ah && o.st === 1 })()`, '丙接手操作'); await sleep(1300)
    if (!OH) ok(!await row('狩獵丙'), '接手操作後仍不列入'); r = await V.ev(`RPC('spec_join', { p_run: '${rh}' })`); ok(r.reason === 'hunt', '接手操作後伺服器仍拒絕', r)
    // 狩獵端收到觀戰報到也不送畫面
    if (!OH) { await H.ev(`(window.__game.SPEC.viewers.set('00000000-0000-0000-0000-000000000000', { at: performance.now() + 1e6, t: 1, n: '假', ct: 0 }), window.__n0 = window.__game.SPEC.stat.n, 1)`); await sleep(1500); ok(await H.ev('!window.__game.SPEC.on && window.__game.SPEC.stat.n === __n0'), '狩獵端不送觀戰畫面') }
    // 手動的觀戰照常：真的看到畫面
    await V.ev(`(() => { const b = [...document.querySelectorAll('#infoBody .mirrow')].find((r) => r.textContent.includes('手動乙')).querySelector('button'); b.onpointerdown(new Event('pointerdown')); return 1 })()`)
    await wait(V, `window.__game.gstate === 'watch' && !!window.__game.G && !!window.__game.G.got`, '觀看手動戰鬥：收到畫面'); await shot(V, '10-觀戰手動')
    ok(await M.ev('window.__game.SPEC.on && window.__game.SPEC.viewers.size === 1'), '乙看得到有一位觀眾')
    // 同一個人：手動打完改成自動狩獵 → 觀戰結束、離開名單、伺服器拒絕新場次
    await M.ev(`(async () => { const g = window.__game; g.enterTown(true); (g.ACCT.firsts = g.ACCT.firsts || new Set()).add('goblin@0'); await g.HUNT.sync(true); return 1 })()`); await sleep(1200); await M.ev('(window.__game.HUNT.start(), 1)')
    await wait(M, `window.__game.gstate === 'play' && window.__game.G.run.hunt === 1 && !!window.__game.G.run.id`, '乙改成自動狩獵', 40000); const rm2 = await M.ev('window.__game.G.run.id'); await wait(V, `window.__game.gstate === 'town'`, '觀戰自動結束')
    await V.ev(`(window.__game.openMirror(), 1)`); await sleep(1500); ok(!await row('手動乙'), '改成狩獵後離開名單'); r = await V.ev(`RPC('spec_join', { p_run: '${rm2}' })`); ok(r.reason === 'hunt', '新的狩獵場次被拒', r)
    // 反過來：狩獵停掉改手動 → 回到名單
    await H.ev(`(window.__game.HUNT.stop('manual', true), window.__game.enterTown(true), 1)`); await sleep(1500); await H.ev(`(window.__game.start(0, 0), 1)`); await wait(H, `window.__game.gstate === 'play' && !!window.__game.G.run.id && window.__game.G.run.hunt !== 1`, '丙改成手動出征', 40000)
    await wait(V, `[...document.querySelectorAll('#infoBody .mirrow')].some((r) => r.textContent.includes('狩獵丙'))`, '改成手動後出現在名單'); r = await V.ev(`RPC('spec_join', { p_run: window.__game.mirList().find((z) => z.o.name === '狩獵丙').o.rid })`); ok(r.ok === true, '伺服器放行手動場次', r)
    // 關閉允許觀戰：規則不變
    await H.ev(`(window.__game.setPut('spec', false), 1)`); await sleep(2500); ok(!await row('狩獵丙'), '關閉「允許別人觀戰」：不列入')
    // 傳奇變身的廣播：狩獵場次帶 h、手動不帶
    const rh2 = await H.ev('window.__game.G.run.id'); await SQL(`update public.runs set started_at = now() - interval '3 minutes' where id in ('${rm2}', '${rh2}')`)
    await SQL(`insert into public.awaken_log (run, user_id, env, kind, form) select id, user_id, 'prod', 'fate', 'dk' from public.runs where id in ('${rm2}', '${rh2}') on conflict (run) do update set kind = 'fate', claimed_at = null`)
    for (const [x, id] of [[M, rm2], [H, rh2]]) await x.ev(`RPC('awaken_claim', { p_run: '${id}', p_t: 100 })`)
    const bc = await SQL(`select data from public.world_bc where kind = 'aw'`), fd = (id) => bc.map((z) => z.data).find((d) => d.r === id)
    ok(fd(rm2) && fd(rm2).h === 1 && fd(rh2) && fd(rh2).h === undefined, '傳奇變身廣播：只有狩獵場次帶 h', bc)
    for (const x of [V, M, H]) { const e = await x.ev('__err'); ok(!e.length, '沒有程式錯誤', e) }
    ok(!mq.bad || !mq.bad.length, '大廳封包都合中繼的規則', (mq.bad || []).slice(0, 3))
} catch (e) { console.error(e); bad++ } finally { for (const k of kills) k(); try { mq.close() } catch (_) { } }
console.log(bad ? `${bad} 項失敗（共 ${n}）` : `全部通過（${n} 項）`); process.exit(bad ? 1 : 0)
