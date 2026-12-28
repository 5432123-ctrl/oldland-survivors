// 世界公告新規則（T-BCRULE，2026-12-25）：紫色以上裝備、強化成功 +10 以上、每則帶實際來源；戰場狩獵訊息不進「全部」「系統」。
//   node tools/test-bcrule.mjs　（PGlite＋schema.sql＋loot.sql，只在記憶體；顯示文字直接執行 src/game.js 的 bcParts）
import fs from 'node:fs'
import crypto from 'node:crypto'
import vm from 'node:vm'
import { boot } from './pg-mock.mjs'
const { db, rpc, user, anon } = await boot()
let fails = 0, n = 0
const ok = (c, m, x) => { n++; if (!c) fails++; console.log(`${c ? '✓' : '✗'} ${m}`, c || x === undefined ? '' : JSON.stringify(x).slice(0, 600)) }
const BETA = 'beta.359.1', PROD = 'prod.359.1'
const q1 = async (s, a = []) => (await db.query(s, a)).rows[0], all = async (s, a = []) => (await db.query(s, a)).rows
const CFG = (await q1(`select v from public.game_config where k = 'loot'`)).v, Q = (k) => CFG.items[k].q | 0
const mkSave = (o = {}) => ({ ep: 1, gold: 1e6, dia: 0, cls: 'knight', bag: Array(48).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: '勇者', ...o })
let nU = 0
const mk = async (role = 'player', guest = false) => {
    const U = { u: guest ? await anon() : await user(`bc${++nU}@example.test`), sid: crypto.randomUUID(), ctx: [1, 2, 3].map(() => Math.random().toString(36).slice(2, 10)).join('.'), name: 'bc' + ++nU }
    await call(U, 'account_bootstrap'); await db.query(`update public.profiles set role = $2, name = $3 where id = $1`, [U.u, role, U.name]); await call(U, 'save_put', { p_data: mkSave(), p_rev: 0 })
    await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, 'goblin', 0), ($1, 'goblin', 1), ($1, 'goblin', 2) on conflict do nothing`, [U.u]); return U
}
const call = async (U, fn, a = {}, ch = PROD) => { const r = await rpc(U.u, fn, a, ch, U.sid, U.ctx); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const sv = (U) => q1(`select data, rev from public.saves where user_id = $1`, [U.u]), put = (U, d) => db.query(`update public.saves set data = $2 where user_id = $1`, [U.u, d])
const bcs = (U) => all(`select id, env, kind, ukey, data from public.world_bc where user_id = $1 order by id`, [U.u]), clear = () => db.query(`delete from public.world_bc where true`)
const rule = (prod) => db.query(`update public.game_config set v = jsonb_set(v, '{new,prod}', $1::jsonb) where k = 'bc'`, [JSON.stringify(prod)])
const ONE = { 2: 'g_sword2', 3: 'g_sword3' }, RED = Object.keys(CFG.items).find((k) => CFG.items[k].sell && Q(k) === 4)
ok(Q('g_sword2') === 2 && Q('g_sword3') === 3 && RED, '測試用裝備：藍、紫、紅', [RED])

await db.query(`update public.game_config set v = jsonb_set(v, '{on,prod}', '"all"') where k = 'bless'`) // 和正式站一樣：祝福強化已開放
await db.query(`update public.game_config set v = jsonb_set(v, '{pk}', '[[0,20,30,25,10,0],[0,20,30,25,10,0],[0,20,30,25,10,0]]') where k = 'loot'`) // 掉落機率調高：樣本穩定
// ── 1. 單人副本掉落與討伐寶箱
const drops = async (U, ch, times, src = 'king') => { // 逐次比對：每件裝備該不該公告
    const out = { want: [], got: [], bad: 0 }
    for (let i = 0; i < times; i++) {
        const r = await call(U, 'run_start', { p_dungeon: 'goblin', p_diff: 2, p_cls: 'knight' }, ch); await db.query(`update public.runs set started_at = now() - interval '660 seconds' where id = $1`, [r.run])
        const d = await call(U, 'run_drop', { p_run: r.run, p_src: src }, ch), b = await all(`select id, data from public.world_bc where ukey like $1`, ['d:' + r.run + ':%'])
        out.want.push(...(d.items || []).map(Q)); out.got.push(...b.map((x) => x.data)); if ((b.length > 0) !== !!d.bc) out.bad++
    }
    return out
}
const P = await mk(), T = await mk('tester'), V = await mk('player', true)
{
    await rule('all')
    const a = await drops(P, PROD, 80)
    ok(a.got.length > 0 && a.got.length === a.want.filter((q) => q >= 3).length && a.got.every((d) => d.q >= 3 && d.src === 'king' && d.dg === 'goblin' && d.df === 2) && !a.bad, `單人副本：${a.want.length} 件掉落，只有 ${a.got.length} 件紫色以上公告，白綠藍不公告；帶副本與難度`, a)
    ok(a.want.some((q) => q === 2), '樣本裡確實有藍色裝備（沒有公告）')
    const wheel = async (U, k, ch) => { const r = await call(U, 'run_start', { p_dungeon: 'goblin', p_diff: 1, p_cls: 'knight' }, ch); await db.query(`update public.runs set started_at = now() - interval '700 seconds', lords = 1, loot = $2 where id = $1`, [r.run, JSON.stringify([[k, 1, 1]])]); const s = await call(U, 'run_settle', { p_run: r.run, p_rev: (await sv(U)).rev, p_t: 600, p_gold: 1, p_kills: 1, p_won: true, p_hp50: false, p_king: false, p_first: false }, ch); return { s, b: await all(`select data from public.world_bc where ukey like $1`, ['w:' + r.run + ':%']) } }
    let w = await wheel(P, ONE[2], PROD); ok(w.s.ok && !w.s.sum.bc && w.b.length === 0, '討伐寶箱轉到藍色：不公告', w)
    w = await wheel(V, ONE[3], PROD); ok(w.s.ok && w.s.sum.bc > 0 && w.b.length === 1 && w.b[0].data.src === 'wheel' && w.b[0].data.df === 1, '討伐寶箱轉到紫色（訪客）：公告一次、回傳編號、來源＝討伐寶箱', w)
    await rule('off')
    w = await wheel(P, ONE[2], PROD); ok(w.b.length === 1, '開關關閉（內測服現況）：藍色照舊公告', w)
    const o = await drops(P, PROD, 40); ok(o.got.length === o.want.filter((q) => q >= 2).length, '開關關閉：單人掉落照舊規則（藍色以上）')
    const t = await drops(T, BETA, 80), t2 = await drops(T, PROD, 20)
    ok(t.got.length > 0 && t.got.length === t.want.filter((q) => q >= 3).length, 'Beta：測試帳號會公告（供驗收），只有紫色以上', t); ok(t2.got.length === 0, '測試帳號在正式站不公告')
}
// ── 2. 強化
const enh = async (U, e, ch, fn = 'enhance_item', x = {}) => { const d = (await sv(U)).data; d.bag = Array(48).fill(null); d.bag[0] = { u: 77, k: 'g_sword1', e }; d.bag[1] = { u: 78, k: 'stone', n: 999 }; d.bag[2] = { u: 79, k: 'bstone', n: 99 }; d.gold = 9e6; await put(U, d); return call(U, fn, { p_uid: 77, p_rev: (await sv(U)).rev, ...x }, ch) }
{
    await rule('all')
    for (const [fn, x, nm] of [['enhance_item', {}, '一般強化'], ['enhance_bless', { p_mode: 'n' }, '強化（新版介面）'], ['enhance_bless', { p_mode: 'b' }, '祝福強化']]) {
        await clear(); const c = { w9: 0, w10: 0, w10b: 0, f: 0, fb: 0, w11: 0, w11b: 0, err: null }
        for (let i = 0; i < 400 && !(c.w9 && c.w10 && c.f && c.w11); i++) for (const e of [8, 9, 10]) { const r = await enh(P, e, PROD, fn, x); if (!r.ok) { c.err = r; continue } if (!r.success) { c.f++; if (r.bc) c.fb++ } else if (e === 8) { c.w9++; if (r.bc) c.fb++ } else if (e === 9) { c.w10++; if (r.bc) c.w10b++ } else { c.w11++; if (r.bc) c.w11b++ } }
        const L = await bcs(P); ok(c.w9 && c.w10 && c.w11 && c.f && c.fb === 0 && c.w10b === c.w10 && c.w11b === c.w11 && L.length === c.w10 + c.w11 && L.every((b) => b.data.ok && b.data.to >= 10), `${nm}：成功到 +9 與失敗都不公告；成功到 +10、+11 每次公告`, c)
    }
    await rule('off'); await clear(); const r = await enh(P, 8, PROD); ok(r.ok && r.bc > 0, '開關關閉：挑戰 +9 照舊公告（不論成敗）', r)
}
// ── 3. 多人團本（正式站與 Beta）
{
    await db.query(`update public.game_config set v = jsonb_set(jsonb_set(v, '{on,prod}', '"all"'), '{norw}', '{"on":{"prod":"off","beta":"off"}}') #- '{boss,lichlord,on}' where k = 'raid'`)
    const raid = async (boss, q, ch, role) => {
        await db.query(`update public.game_config set v = jsonb_set(v, array['boss', $1, 'pq'], $2::jsonb) where k = 'raid'`, [boss, JSON.stringify([0, 1, 2, 3, 4, 5].map((i) => (i === q ? 100 : 0)))])
        const A = await mk(role), B = await mk(role); const need = (await q1(`select v -> 'boss' -> $1 -> 'need' x from public.game_config where k = 'raid'`, [boss])).x
        if (need) for (const U of [A, B]) await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, $2, $3) on conflict do nothing`, [U.u, need.dg, need.df])
        const c = await call(A, 'raid_create', { p_boss: boss, p_pub: true }, ch); if (!c.ok) return { c }
        await call(B, 'raid_join', { p_room: c.room.id, p_code: null }, ch); await call(B, 'raid_set', { p_op: 'ready' }, ch); const s = await call(A, 'raid_start', {}, ch); if (!s.ok) return { s }
        await db.query(`update public.raid_rooms set started_at = now() - interval '300 seconds' where id = $1`, [c.room.id])
        const end = async (U) => call(U, 'raid_end', { p_room: c.room.id, p_res: 'win', p_t: 300, p_act: [0, 1], p_rev: (await sv(U)).rev }, ch)
        await end(A); const b = await end(B), a = await end(A), dup = await end(A); return { a, b, dup, L: [...await bcs(A), ...await bcs(B)] }
    }
    await rule('all')
    for (const [boss, ch, role] of [['gobking', PROD, 'player'], ['lichlord', PROD, 'player'], ['gobking', BETA, 'tester'], ['lichlord', BETA, 'tester']]) {
        const r = await raid(boss, 3, ch, role), st = ch === BETA ? 'Beta' : '正式站'
        ok(r.a && r.a.ok && r.a.bc > 0 && r.b.bc > 0 && r.L.length === 2 && r.L.every((x) => x.data.src === 'raid' && x.data.rb === boss && !x.data.dg && x.env === (ch === BETA ? 'beta' : 'prod')), `團本 ${boss}（${st}）：紫色每人各公告一次、來源＝團本首領、重送不重複`, r)
        const b = await raid(boss, 2, ch, role); ok(b.a && b.a.ok && b.a.items.length === 1 && !b.a.bc && b.L.length === 0, `團本 ${boss}（${st}）：藍色不公告`, b)
    }
    await rule('off'); const o = await raid('gobking', 2, PROD, 'player'); ok(o.a && o.a.bc > 0 && o.L.length === 2, '開關關閉：團本藍色照舊公告', o)
}
// ── 4. 世界 BOSS 與狩獵寶箱
{
    await db.query(`update public.game_config set v = jsonb_set(v, '{chest,on}', '{"prod":"all","beta":"tester"}') where k = 'wb'`)
    const claim = async (U, env, gear) => { const ev = (await q1(`insert into public.wb_events (env, kind, t0, state, secret, anchor, hz, cfg, res, ended_at) values ($1, 'test', now(), 'done', null, 'x', 8, '{}', 'win', now()) returning id`, [env])).id; await db.query(`insert into public.wb_rewards (ev, user_id, tier, score, titles, gear, bag, stat, chest, top) values ($1, $2, 2, 1, '[]', $3, '[]', '{}', 0, false)`, [ev, U.u, JSON.stringify(gear)]); const f = async () => call(U, 'wb_claim', { p_ev: ev, p_rev: (await sv(U)).rev }, env === 'beta' ? BETA : PROD); const r = await f(), dup = await f(); return { r, dup, L: (await bcs(U)).filter((x) => x.ukey.startsWith('wb:' + ev)) } }
    await rule('all'); const U = await mk(), S = await mk('tester')
    for (const [who, env] of [[U, 'prod'], [S, 'beta']]) { const r = await claim(who, env, [ONE[2], ONE[3], ONE[3], RED]); ok(r.r.ok && r.r.bc > 0 && r.dup.dup && !r.dup.bc && r.L.length === 3 && r.L.every((x) => x.data.src === 'wb' && x.data.q >= 3 && x.env === env), `世界 BOSS（${env}）：藍色不公告、紫紅各一則（同名兩件也各一則）、回傳編號、重複領不再公告`, r) }
    await rule('off'); const o = await claim(U, 'prod', [ONE[3], RED]); ok(o.L.length === 1 && o.L[0].data.q === 4, '開關關閉：世界 BOSS 照舊只公告紅色', o.L)
    const chest = async (V2, q, ch) => { await db.query(`update public.game_config set v = jsonb_set(v, '{chest,pq}', $1::jsonb) where k = 'wb'`, [JSON.stringify([0, 1, 2, 3, 4, 5].map((i) => (i === q ? 100 : 0)))]); await clear(); if (ch === BETA) await call(V2, 'wb_chest_test', { p_n: 1 }, BETA); else { const d = (await sv(V2)).data; d.bag = Array(48).fill(null); d.bag[0] = { u: 0, k: 'wbchest', n: 1 }; await put(V2, d) } const id = crypto.randomBytes(9).toString('base64url'), f = async () => call(V2, 'wb_chest_open', { p_rev: (await sv(V2)).rev, p_rid: id }, ch); const r = await f(), dup = await f(); return { r, dup, L: await bcs(V2) } }
    await rule('all')
    for (const [who, ch] of [[U, PROD], [S, BETA]]) for (const q of [2, 3, 4]) { const r = await chest(who, q, ch); ok(r.r.ok && r.r.q === q && r.dup.dup && !r.dup.bc && (q >= 3 ? r.r.bc > 0 && r.L.length === 1 && r.L[0].data.src === 'wbc' && r.L[0].data.q === q : !r.r.bc && r.L.length === 0), `狩獵寶箱（${ch.slice(0, 4)}）開出品質 ${q}：${q >= 3 ? '公告一次' : '不公告'}、重送不重複`, r) }
    await rule('off'); const c3 = await chest(U, 3, PROD), c4 = await chest(U, 4, PROD); ok(c3.L.length === 0 && c4.L.length === 1, '開關關閉：寶箱照舊只公告紅色')
}
// ── 5. 聖誕兌換商店
{
    const h = (x) => new Date(Date.now() + x * 3600e3).toISOString(); await db.query(`update public.game_config set v = v || $1::jsonb where k = 'xmas'`, [JSON.stringify({ t0: h(-24), t1: h(240), t2: h(320), on: { prod: 'all', beta: 'tester' } })])
    const buy = async (U, env, id, pick) => { await db.query(`insert into public.xmas_acct as a (user_id, env, pts) values ($1, $2, 3000) on conflict (user_id, env) do update set pts = 3000`, [U.u, env]); return call(U, 'xmas_buy', { p_id: id, p_pick: pick || null, p_rev: (await sv(U)).rev }, env === 'beta' ? BETA : PROD) }
    await rule('all'); const A = await mk(), B = await mk('tester')
    for (const [U, env] of [[A, 'prod'], [B, 'beta']]) {
        const r = await buy(U, env, 'red'), w = await buy(U, env, 'wpn', 'g_sword3'), p = await buy(U, env, 'pot_r'), again = await buy(U, env, 'red'), L = await bcs(U)
        ok(r.ok && r.bc > 0 && w.ok && !w.bc && p.ok && !p.bc && !again.ok && L.length === 1 && L[0].data.src === 'xbox' && L[0].data.q === 4 && L.every((x) => x.env === env), `聖誕兌換（${env}）：紅色裝備箱公告一次；自選紫裝（商店購買）與藥水不公告`, { r, w, p, L })
    }
    await rule('off'); const C = await mk(), r = await buy(C, 'prod', 'red'); ok(r.ok && !r.bc && (await bcs(C)).length === 0, '開關關閉：聖誕兌換照舊不公告')
}
// ── 6. 內部函式不能直接呼叫
for (const f of ['_bc_new()', '_bc_q(integer)', '_bc_enh(integer, boolean)', '_bc_add(uuid, text, text, jsonb)']) ok((await q1(`select has_function_privilege('authenticated', 'public.${f}', 'execute') or has_function_privilege('anon', 'public.${f}', 'execute') x`)).x === false, `${f} 不開放給玩家`)

// ── 7. 顯示文字（執行 src/game.js 的 bcParts）
const G = fs.readFileSync(new URL('../src/game.js', import.meta.url), 'utf8').replace(/\r/g, ''), RJ = fs.readFileSync(new URL('../src/raidsim.js', import.meta.url), 'utf8')
{
    const code = G.slice(G.indexOf('const BC_SRC = '), G.indexOf('function bcNodes('))
    const bosses = Object.fromEntries([['gobking', '王座討伐戰'], ['lichlord', '永夜聖所']].map(([k, t]) => [k, { title: t, name: (RJ.match(new RegExp(`name: '([^']+)', title: '${t}'`)) || [])[1] }]))
    const ctx = { ITEMS: { p: { name: '紫劍', q: 3, slot: 'weapon' } }, RARITY: Array(6).fill(0).map((_, i) => ['', 'c' + i]), CLASSES: {}, FORMS: {}, XMAS: null, RAID: { BOSSES: bosses }, DUNGEONS: [{ id: 'goblin', name: '哥布林之夜' }, { id: 'castle', name: '失落的王城' }], diffsOf: () => [{ name: '普通' }, { name: '困難' }, { name: '地獄' }], dfOf: (D, f) => f | 0, cleanText: (t, k) => String(t || '').slice(0, k), clamp: (v, a, b) => Math.max(a, Math.min(b, v)), fmtTime: String, awOn: () => false }
    const parts = vm.runInNewContext(code + '\nbcParts', ctx), tx = (d, kind = 'drop') => { const r = parts({ kind, d: { n: '阿明', k: 'p', q: 3, ...d } }); return r && r.slice(2).map((s) => (Array.isArray(s) ? s[0] : s)).join('') }
    const E = [[{ src: 'mob', dg: 'goblin', df: 0 }, '阿明 在單人副本〈哥布林之夜〉擊敗精英怪，獲得了 紫劍！'], [{ src: 'king', dg: 'castle', df: 2 }, '阿明 在單人副本〈失落的王城・地獄〉擊敗首領，獲得了 紫劍！'], [{ src: 'lord', dg: 'castle', df: 1 }, '阿明 在單人副本〈失落的王城・困難〉擊敗終局王，獲得了 紫劍！'],
        [{ src: 'wheel', dg: 'goblin', df: 2 }, '阿明 在單人副本〈哥布林之夜・地獄〉從討伐寶箱（小瑪莉）獲得了 紫劍！', 'wheel'], [{ src: 'raid', rb: 'gobking' }, '阿明 在多人團本〈王座討伐戰〉擊敗哥布林王，獲得了 紫劍！'], [{ src: 'raid', rb: 'lichlord' }, '阿明 在多人團本〈永夜聖所〉擊敗巫妖王，獲得了 紫劍！'],
        [{ src: 'wb' }, '阿明 在世界 BOSS〈血月降臨〉獲得了 紫劍！'], [{ src: 'wbc' }, '阿明 開啟「血月古龍狩獵寶箱」獲得了 紫劍！'], [{ src: 'xbox' }, '阿明 開啟聖誕活動「隨機紅色裝備箱」獲得了 紫劍！'],
        [{ src: '???', dg: 'goblin', df: 2 }, '阿明 獲得了 紫劍！']]
    for (const [d, want, kind] of E) ok(tx(d, kind) === want, want, tx(d, kind))
    ok([{ src: 'king', dg: 'goblin', q: 2 }, { src: 'raid', rb: 'gobking', q: 2 }, { src: 'wbc', q: 1 }].every((d) => tx(d) === null), '藍色以下：就算收到也不顯示')
    ok(tx({ ok: true, to: 9 }, 'enh') === null && tx({ ok: false, to: 11, gone: true }, 'enh') === null && tx({ ok: true, to: 10 }, 'enh') === '阿明 將 紫劍 強化至 +10，成功了！', '強化：+9 與失敗不顯示，成功 +10 顯示')
    ok(tx({ dg: 'goblin', df: 1, w: true, t: 100 }, 'run') === null && !/rpc\('run_bc'/.test(G), '戰報：不顯示，用戶端也不再請伺服器寫')
}
// ── 8. 聊天室：戰場狩獵的訊息
{
    const pass = vm.runInNewContext(G.slice(G.indexOf('const CH_ALL = '), G.indexOf('\n', G.indexOf('const CH_ALL0'))) + '\nconst CH_TABS = [["all"], ["sys"], ["combat"], ["loot"]]\n' + G.slice(G.indexOf('function chatPrefOf('), G.indexOf('const chPref = ')) + G.slice(G.indexOf('function chPass('), G.indexOf('const chTownOn')) + '\n;({ chPass, chatPrefOf })')
    const old = pass.chatPrefOf({ t: 'all', a: { world: 1, combat: 1, hf: 1, loot: 1, cm: 1, sys: 1 } }), see = (r, t) => pass.chPass(r, t, old)
    ok(!see({ ch: 'combat' }, 'all') && !see({ ch: 'loot' }, 'all') && !see({ ch: 'combat' }, 'sys') && see({ ch: 'sys' }, 'all') && see({ ch: 'world' }, 'all'), '「全部」「系統」沒有戰鬥與戰利品訊息（以前勾選過的玩家也一樣）')
    ok(see({ ch: 'combat' }, 'combat') && see({ ch: 'loot' }, 'loot') && see({ ch: 'combat', imp: 1 }, 'all'), '「戰鬥」「戰利品」分頁照舊；重要公告照舊穿透')
    const end = G.slice(G.indexOf('function cbEnd('), G.indexOf('function update(dt)')), H = fs.readFileSync(new URL('../src/hunt.js', import.meta.url), 'utf8')
    ok(!/'sys'/.test(end) && !/chatLine\([^\n]*null, 'sys'\)/.test(H), '自動狩獵的開始、每場結果、停止：不進「系統」')
}
console.log(`\n${n - fails}/${n} 通過`); process.exit(fails ? 1 : 0)
