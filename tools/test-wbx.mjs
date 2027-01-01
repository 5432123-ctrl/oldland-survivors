// 血月古龍專屬掉落（2027-01）的伺服器測試：PGlite＋schema.sql＋loot.sql，只在記憶體，不連任何線上服務。
//   node tools/test-wbx.mjs
// 涵蓋：開關（正式站預設關）、結算時每人另外抽一次（原有獎勵照舊）、機率分布、領獎入帳（箱子進背包、寵物記在 pets、已有寵物換防具箱、Beta 不進存檔）、
//   開箱（武器箱自選、防具箱隨機、重送同一個編號、背包滿不開、戰鬥中不開、版本不符）、專屬裝備不能一般強化與祝福強化、存檔不能憑空多出或弄丟箱子、GM 信件鎖、內部函式權限、營運紀錄欄位。
import crypto from 'node:crypto'
import { boot } from './pg-mock.mjs'
const { db, rpc, user, anon } = await boot()
const BETA = 'beta.403.0', PROD = 'prod.403.0'
let fail = 0
const ok = (c, m, x) => { console.log(`${c ? '✓' : '✗'} ${m}`, x === undefined ? '' : JSON.stringify(x).slice(0, 260)); if (!c) fail++ }
const q1 = async (s, a = []) => (await db.query(s, a)).rows[0]
const dev = () => ({ sid: crypto.randomUUID(), ctx: [1, 2, 3].map(() => Math.random().toString(36).slice(2, 10)).join('.') })
const call = async (u, d, fn, a = {}, ch = PROD) => { const r = await rpc(u, fn, a, ch, d.sid, d.ctx); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const CFG = (await q1(`select v from public.game_config where k = 'loot'`)).v
const mkSave = (o = {}) => ({ ep: 1, gold: 1000, dia: 0, cls: 'knight', bag: Array(CFG.bag || 48).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: '勇者', ...o })
let nU = 0
const mk = async (role = 'player', guest = false) => {
    const u = guest ? await anon() : await user(`wbx${++nU}@example.test`), d = dev()
    await call(u, d, 'account_bootstrap')
    await db.query(`update public.profiles set role = $2, name = $3 where id = $1`, [u, role, 'wbx' + ++nU])
    await call(u, d, 'save_put', { p_data: mkSave(), p_rev: 0 })
    await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, 'goblin', 0) on conflict do nothing`, [u])
    return { u, d }
}
const mkKey = async (env) => { const k = 'olw_' + crypto.randomBytes(32).toString('base64url'); await db.query(`insert into public.wb_keys (label, hash, env) values ($1, sha256(convert_to($2, 'UTF8')), $3)`, ['t-' + env, k, env]); return k }
const svc = async (key, what, arg = {}) => (await rpc(null, 'wb_svc', { p_what: what, p_arg: arg }, null, null, null, { 'x-ol-wb-key': key })).body
const sv = (u) => q1(`select data, rev from public.saves where user_id = $1`, [u])
const cnt = (d, k) => [...(d.bag || []), ...(d.box || [])].filter((x) => x && x.k === k).reduce((n, x) => n + (x.n || 1), 0)
const rid = () => crypto.randomBytes(9).toString('base64url')
const setEx = (path, val) => db.query(`update public.game_config set v = jsonb_set(v, $1::text[], $2::jsonb) where k = 'wb'`, [['ex', ...path], JSON.stringify(val)])
const give = (u, k, n) => db.query(`update public.saves set data = (public._loot_put(data, $2, $3, public._wbx_lc((select v from public.game_config where k = 'loot')), '[]'::jsonb)) -> 'd' where user_id = $1`, [u, k, n])
const KB = await mkKey('beta'), KP = await mkKey('prod')
await db.query(`update public.game_config set v = '"all"'::jsonb where k = 'loot_strict'`)
await db.query(`update public.game_config set v = v || jsonb_build_object('dow', (extract(dow from now() at time zone 'Asia/Taipei')::int + 3) % 7) where k = 'wb'`)
async function event(env, people, kind = 'weekly') {
    const id = (await q1(`insert into public.wb_events (env, kind, t0, state, secret, anchor, hz, cfg) values ($1, $2, now() - interval '2 minutes', 'run', $3, $4, 8, '{}') returning id`,
        [env, kind, crypto.randomBytes(24).toString('hex'), crypto.randomBytes(16).toString('hex')])).id
    let s = 0
    for (const p of people) await db.query(`insert into public.wb_joins (ev, user_id, slot, name, cls, sg) values ($1, $2, $3, 'x', 'knight', public._seat_gen($2))`, [id, p.u, s++])
    return id
}
const rowsOf = (scores) => scores.map((sc, i) => ({ slot: i, tier: sc[0], sc: sc[1], dmg: 100, rs: 3.5, imm: 1200, er: 4, dth: [0, 1, 1, 0], deadT: 61, heal: 900, downs: 2 }))
const end = (K, ev, res, scores, brk = []) => svc(K, 'end', { id: ev, result: { res, t: 700, n: scores.length, brk, rows: rowsOf(scores), tel: { v: 3, ph: [100, 200, 300] }, wipes: 1 } })
const exOf = async (ev) => (await db.query(`select j.slot, w.ex from public.wb_rewards w join public.wb_joins j on j.ev = w.ev and j.user_id = w.user_id where w.ev = $1 order by j.slot`, [ev])).rows.map((r) => r.ex)

// ── 1. 預設設定
{
    const x = (await q1(`select v -> 'ex' x from public.game_config where k = 'wb'`)).x
    ok(x && x.on.prod === 'off' && x.on.beta === 'tester' && x.p.w === 0.005 && x.p.a === 0.01 && x.p.p === 0.01, '預設：正式站關閉、Beta 測試玩家；武器箱 0.5%、防具箱 1%、寵物 1%（沒有 97.5%）', x)
    ok(x.box.wbwbox.length === 4 && x.box.wbabox.length === 5 && [...x.box.wbwbox, ...x.box.wbabox].every((k) => CFG.items[k] && CFG.items[k].q === 4), '箱子的內容都是掉落設定認得的紅色裝備', x.box)
    const ei = (await db.query(`select k from public.enh_items where k like 'dr\\_%'`)).rows
    ok(ei.length === 0 && (await q1(`select count(*)::int n from public.enh_items`)).n > 150, '專屬裝備不在強化表（其他裝備照舊）', ei)
    ok(!['dr_sword', 'wbwbox', 'wbabox'].some((k) => JSON.stringify(CFG.dg).includes(k) || JSON.stringify(CFG.wheel || {}).includes(k)), '專屬裝備與箱子不在任何副本掉落池或輪盤')
    const A = await mk('tester')
    let r = await call(A.u, A.d, 'wb_info', {}, BETA); ok(r.ex && r.ex.on === true && r.ex.p.w === 0.005 && r.ex.pet === 'wp_drake', 'wb_info 帶專屬掉落的設定（機率由伺服器回傳）', r.ex)
    r = await call(A.u, A.d, 'wb_info', {}, PROD); ok(r.ex && r.ex.on === false, '正式站關閉', r.ex && r.ex.on)
}
// ── 2. 正式站關閉：結算不抽；原有獎勵照舊
const U = [await mk(), await mk(), await mk(), await mk('player', true)]
{
    await setEx(['p'], { w: 1, a: 0, p: 0 })
    const ev = await event('prod', U); const s = await end(KP, ev, 'win', [[3, 9], [2, 5], [1, 1], [0, 0]], [1, 3])
    ok(s.ok && (await exOf(ev)).every((x) => x === null), '開關關著：就算機率是 100% 也不抽', await exOf(ev))
    const w = await q1(`select gear, bag, stat from public.wb_rewards where ev = $1 and user_id = $2`, [ev, U[0].u])
    ok(w.bag.length > 0 && w.stat.rs === 3.5 && w.stat.imm === 1200 && w.stat.er === 4 && w.stat.deadT === 61 && w.stat.heal === 900 && Array.isArray(w.stat.dth), '原有獎勵照發；每人的營運紀錄多了機制秒數、免疫傷害、侵蝕層數、死因、倒地時間、治療', w.stat)
    const e = await q1(`select result from public.wb_events where id = $1`, [ev]); ok(e.result.tel && e.result.tel.v === 3 && e.result.wipes === 1 && !e.result.rows, '整場的營運紀錄（tel）存在場次上', Object.keys(e.result))
    const r = await call(U[0].u, U[0].d, 'wbx_open', { p_rev: 1, p_rid: rid(), p_box: 'wbwbox', p_pick: 'dr_sword' }); ok(r.reason === 'off', '開關關著：不能開箱', r)
}
// ── 3. 打開：討伐成功、有效貢獻的每人抽一次；失敗不抽
await setEx(['on', 'prod'], 'all')
let EV
{
    EV = await event('prod', U); await end(KP, EV, 'win', [[3, 9], [2, 5], [1, 1], [0, 0]], [1])
    const x = await exOf(EV); ok(x.length === 3 && x.every((v) => v === 'w'), '討伐成功：有效貢獻（等級 ≥ 1）的三人各抽一次；沒有貢獻的人沒有獎勵', x)
    const ev2 = await event('prod', U); await end(KP, ev2, 'fail', [[3, 9], [2, 5], [1, 1], [1, 1]]); ok((await exOf(ev2)).every((v) => v === null), '討伐失敗：不抽', await exOf(ev2))
}
// ── 4. 機率分布（預設值）
{
    await setEx(['p'], { w: 0.005, a: 0.01, p: 0.01 })
    const r = await q1(`select count(*) filter (where x = 'w')::int w, count(*) filter (where x = 'a')::int a, count(*) filter (where x = 'p')::int p, count(*) filter (where x is null)::int z from (select public._wb_ex_roll('prod') x from generate_series(1, 200000)) t`)
    ok(Math.abs(r.w - 1000) < 160 && Math.abs(r.a - 2000) < 220 && Math.abs(r.p - 2000) < 220 && r.w + r.a + r.p + r.z === 200000, '二十萬次：武器箱約 0.5%、防具箱約 1%、寵物約 1%、其餘沒有', r)
    await setEx(['bp'], { w: 0.3, a: 0.3, p: 0.3 })
    const b = await q1(`select count(*) filter (where public._wb_ex_roll('beta') is not null)::int n, count(*) filter (where public._wb_ex_roll('prod') is not null)::int m from generate_series(1, 2000)`)
    ok(b.n > 1600 && b.m < 120, 'Beta 站可以另外設定測試機率（bp）；正式站不受影響', b)
    await db.query(`update public.game_config set v = v #- '{ex,bp}' where k = 'wb'`)
    await setEx(['p'], { w: 'x' }); ok((await q1(`select public._wb_ex_roll('prod') x`)).x === null, '機率寫錯：不抽（不擋結算）'); await setEx(['p'], { w: 0.005, a: 0.01, p: 0.01 })
}
// ── 5. 領獎：箱子進背包（訪客同一套）、寵物、已有寵物換防具箱
{
    const b0 = await sv(U[0].u)
    let r = await call(U[0].u, U[0].d, 'wb_claim', { p_ev: EV, p_rev: b0.rev })
    const a = await sv(U[0].u)
    ok(r.ok && r.ex && r.ex.t === 'w' && r.ex.k === 'wbwbox' && cnt(a.data, 'wbwbox') === 1 && a.rev === b0.rev + 1, '領獎：古龍武器箱放進背包', r.ex)
    ok(r.gear.every((k) => cnt(a.data, k) >= 1) && r.bag.every((b) => cnt(a.data, b[0]) >= b[1]), '原有的現場掉寶與材料一樣入帳（沒有被取代）', { gear: r.gear, bag: r.bag })
    r = await call(U[0].u, U[0].d, 'wb_claim', { p_ev: EV, p_rev: a.rev }); ok(r.dup && cnt((await sv(U[0].u)).data, 'wbwbox') === 1, '重複領：同一份結果、不會多一個')
    await db.query(`update public.wb_rewards set ex = 'p' where ev = $1 and user_id = $2`, [EV, U[1].u])
    r = await call(U[1].u, U[1].d, 'wb_claim', { p_ev: EV, p_rev: (await sv(U[1].u)).rev })
    const pt = await q1(`select k, src, env from public.pets where user_id = $1`, [U[1].u])
    ok(r.ok && r.ex.t === 'p' && r.ex.pet === 'wp_drake' && pt && pt.k === 'wp_drake' && pt.src === 'wb' && pt.env === 'prod', '抽到寵物：記在 pets（來源 wb）', [r.ex, pt])
    r = await call(U[1].u, U[1].d, 'pet_set', { p_k: 'wp_drake' }); ok(r.ok, '得到的寵物可以帶出戰', r.ok === true ? undefined : r)
    const pv = r; const tok = pv && pv.pets && pv.pets.tok, nm = (await q1(`select name from public.profiles where id = $1`, [U[1].u])).name
    if (tok) { const v = await call(U[0].u, U[0].d, 'pet_show_ok', { p_q: [[nm, 'wp_drake', tok], [nm, 'wp_drake', '0'.repeat(16)]] }); ok(v[0] === true && v[1] === false, '別人看得到這隻寵物（憑證核對通過；假憑證不通過）', v) } else ok(false, '拿不到寵物憑證', pv && pv.pets)
    const ev3 = await event('prod', [U[1]]); await end(KP, ev3, 'win', [[1, 1]]); await db.query(`update public.wb_rewards set ex = 'p' where ev = $1`, [ev3])
    r = await call(U[1].u, U[1].d, 'wb_claim', { p_ev: ev3, p_rev: (await sv(U[1].u)).rev })
    ok(r.ok && r.ex.t === 'a' && r.ex.dup === 'wp_drake' && cnt((await sv(U[1].u)).data, 'wbabox') === 1 && (await q1(`select count(*)::int n from public.pets where user_id = $1`, [U[1].u])).n === 1, '已經有這隻寵物：換成一個古龍防具箱', r.ex)
    await db.query(`update public.wb_rewards set ex = 'a' where ev = $1 and user_id = $2`, [EV, U[2].u])
    r = await call(U[2].u, U[2].d, 'wb_claim', { p_ev: EV, p_rev: (await sv(U[2].u)).rev }); ok(r.ok && r.ex.k === 'wbabox' && cnt((await sv(U[2].u)).data, 'wbabox') === 1, '抽到防具箱：放進背包', r.ex)
    // 訪客
    const G = U[3], ev4 = await event('prod', [G]); await end(KP, ev4, 'win', [[1, 1]]); await db.query(`update public.wb_rewards set ex = 'w' where ev = $1`, [ev4])
    r = await call(G.u, G.d, 'wb_claim', { p_ev: ev4, p_rev: (await sv(G.u)).rev }); ok(r.ok && cnt((await sv(G.u)).data, 'wbwbox') === 1, '訪客帳號同一套規則', r.ex)
    // 背包滿：寄沒有期限的信
    const F = await mk(); await db.query(`update public.saves set data = jsonb_set(data, '{bag}', (select jsonb_agg(jsonb_build_object('k', 'g_sword1', 'u', 5000 + i)) from generate_series(1, $2) i)) where user_id = $1`, [F.u, CFG.bag || 48])
    const ev5 = await event('prod', [F]); await end(KP, ev5, 'win', [[1, 1]]); await db.query(`update public.wb_rewards set ex = 'w', gear = '[]', bag = '[]' where ev = $1`, [ev5])
    r = await call(F.u, F.d, 'wb_claim', { p_ev: ev5, p_rev: (await sv(F.u)).rev })
    const ml = await q1(`select items, expires_at from public.mails where user_id = $1 and title = '古龍寶箱（代為保管）'`, [F.u])
    ok(r.ok && ml && ml.items[0].k === 'wbwbox' && ml.expires_at === null, '背包放不下：寄一封沒有期限的信代為保管', ml)
    // Beta：只顯示，不進存檔；寵物記在 Beta 自己那一份
    await setEx(['bp'], { w: 0, a: 0, p: 1 })
    const T = await mk('tester'), evb = await event('beta', [T], 'test'); await end(KB, evb, 'win', [[1, 1]])
    const t0 = await sv(T.u); r = await call(T.u, T.d, 'wb_claim', { p_ev: evb, p_rev: t0.rev }, BETA)
    ok(r.ok && r.test && r.ex.t === 'p' && (await sv(T.u)).rev === t0.rev && (await q1(`select env from public.pets where user_id = $1`, [T.u])).env === 'beta', 'Beta 測試場：寵物記在 Beta 那一份，存檔不動', r.ex)
    await setEx(['bp'], { w: 1, a: 0, p: 0 }); const evc = await event('beta', [T], 'test'); await end(KB, evc, 'win', [[1, 1]])
    r = await call(T.u, T.d, 'wb_claim', { p_ev: evc, p_rev: t0.rev }, BETA); ok(r.ok && r.ex.k === 'wbwbox' && cnt((await sv(T.u)).data, 'wbwbox') === 0, 'Beta 測試場抽到箱子：只顯示結果，不進存檔（要測開箱用 GM 信件寄）', r.ex)
    await db.query(`update public.game_config set v = v #- '{ex,bp}' where k = 'wb'`)
}
// ── 6. 開箱
{
    const A = U[0]; let b = await sv(A.u), r
    r = await call(A.u, A.d, 'wbx_open', { p_rev: b.rev, p_rid: rid(), p_box: 'wbwbox' }); ok(r.reason === 'bad', '武器箱沒有選武器：不開', r)
    r = await call(A.u, A.d, 'wbx_open', { p_rev: b.rev, p_rid: rid(), p_box: 'wbwbox', p_pick: 'dr_head' }); ok(r.reason === 'bad', '武器箱選防具：不開', r)
    r = await call(A.u, A.d, 'wbx_open', { p_rev: b.rev, p_rid: rid(), p_box: 'wbwbox', p_pick: 'f_pal4' }); ok(r.reason === 'bad', '武器箱選別的紅色武器：不開', r)
    r = await call(A.u, A.d, 'wbx_open', { p_rev: b.rev, p_rid: rid(), p_box: 'wbchest', p_pick: 'dr_sword' }); ok(r.reason === 'bad', '不是古龍寶箱：不開', r)
    r = await call(A.u, A.d, 'wbx_open', { p_rev: b.rev - 1, p_rid: rid(), p_box: 'wbwbox', p_pick: 'dr_sword' }); ok(r.reason === 'stale' && r.rev === b.rev, '存檔版本不符：不開', r)
    r = await call(A.u, A.d, 'wbx_open', { p_rev: b.rev, p_rid: rid(), p_box: 'wbabox' }); ok(r.reason === 'noitem', '沒有防具箱：不開', r)
    ok(cnt((await sv(A.u)).data, 'wbwbox') === 1 && (await sv(A.u)).rev === b.rev, '以上都沒有動到存檔')
    const id = rid(); r = await call(A.u, A.d, 'wbx_open', { p_rev: b.rev, p_rid: id, p_box: 'wbwbox', p_pick: 'dr_staff' })
    let a = await sv(A.u); const it = a.data.bag.find((x) => x && x.k === 'dr_staff')
    ok(r.ok && r.k === 'dr_staff' && r.q === 4 && r.left === 0 && cnt(a.data, 'wbwbox') === 0 && it && !it.e && a.rev === b.rev + 1, '武器箱：得到自己選的武器（沒有強化等級）、箱子扣掉', it)
    r = await call(A.u, A.d, 'wbx_open', { p_rev: a.rev, p_rid: id, p_box: 'wbwbox', p_pick: 'dr_sword' }); ok(r.dup && r.k === 'dr_staff' && cnt((await sv(A.u)).data, 'dr_staff') === 1 && cnt((await sv(A.u)).data, 'dr_sword') === 0, '重送同一個編號：同一份結果，不會再給一件、也不能改選')
    const lg = await q1(`select count(*)::int n from public.asset_log where user_id = $1 and k = 'dr_staff'`, [A.u]).catch(() => null); if (lg) ok(lg.n >= 1, '裝備有來源紀錄', lg)
    // 不能強化
    b = await sv(A.u); await db.query(`update public.saves set data = data || '{"gold": 9000000}'::jsonb || jsonb_build_object('bag', data -> 'bag') where user_id = $1`, [A.u]); await give(A.u, 'stone', 50)
    b = await sv(A.u); const st0 = cnt(b.data, 'stone'); r = await call(A.u, A.d, 'enhance_item', { p_uid: it.u, p_rev: b.rev }); const a2 = await sv(A.u)
    ok(!r.ok && !a2.data.bag.find((x) => x && x.k === 'dr_staff').e && st0 > 0 && cnt(a2.data, 'stone') === st0 && a2.data.gold === b.data.gold, '一般強化：伺服器拒絕，不扣材料', r)
    r = await call(A.u, A.d, 'enhance_bless', { p_uid: it.u, p_rev: a2.rev, p_mode: 'b' }); ok(!r.ok && !(await sv(A.u)).data.bag.find((x) => x && x.k === 'dr_staff').e, '祝福強化：伺服器拒絕', r)
    const hack = JSON.parse(JSON.stringify((await sv(A.u)).data)); hack.bag.find((x) => x && x.k === 'dr_staff').e = 12
    await call(A.u, A.d, 'save_put', { p_data: hack, p_rev: (await sv(A.u)).rev }); ok(!((await sv(A.u)).data.bag.find((x) => x && x.k === 'dr_staff').e > 0), '存檔自己寫上強化等級：被伺服器拿掉', (await sv(A.u)).data.bag.find((x) => x && x.k === 'dr_staff'))
    // 防具箱：隨機部位、分布、重送不重抽
    const C = await mk(); await give(C.u, 'wbabox', 60); const got = {}
    for (let i = 0; i < 40; i++) { const s = await sv(C.u); r = await call(C.u, C.d, 'wbx_open', { p_rev: s.rev, p_rid: rid(), p_box: 'wbabox', p_pick: 'dr_body' }); if (!r.ok) break; got[r.k] = (got[r.k] || 0) + 1 }
    ok(Object.keys(got).length === 5 && Object.keys(got).every((k) => k.startsWith('dr_') && CFG.items[k].w === 0) && Object.values(got).reduce((x, y) => x + y, 0) === 40 && Object.values(got).every((n) => n >= 2 && n <= 18), '防具箱開 40 個：五個部位都開得出來（指定部位無效）', got)
    const id2 = rid(), s1 = await sv(C.u); r = await call(C.u, C.d, 'wbx_open', { p_rev: s1.rev, p_rid: id2, p_box: 'wbabox' }); const k1 = r.k
    let same = true; for (let i = 0; i < 6; i++) { const q = await call(C.u, C.d, 'wbx_open', { p_rev: (await sv(C.u)).rev, p_rid: id2, p_box: 'wbabox' }); same = same && q.dup && q.k === k1 }
    ok(same && cnt((await sv(C.u)).data, 'wbabox') === 19, '防具箱重送同一個編號：結果不變（不能靠重送重抽）、只扣一個', k1)
    // 背包滿
    const sF = await sv(C.u); await db.query(`update public.saves set data = jsonb_set(data, '{bag}', (select jsonb_agg(coalesce(case when x.v ->> 'k' is not null then x.v end, jsonb_build_object('k', 'g_sword1', 'u', 7000 + x.i))) from jsonb_array_elements(data -> 'bag') with ordinality x(v, i))) where user_id = $1`, [C.u])
    r = await call(C.u, C.d, 'wbx_open', { p_rev: sF.rev, p_rid: rid(), p_box: 'wbabox' }); ok(r.reason === 'full' && cnt((await sv(C.u)).data, 'wbabox') === 19, '背包滿：整個不開，箱子留著', r)
    // 戰鬥中
    const D = await mk(); await give(D.u, 'wbwbox', 1); const evr = await event('prod', [D])
    r = await call(D.u, D.d, 'wbx_open', { p_rev: (await sv(D.u)).rev, p_rid: rid(), p_box: 'wbwbox', p_pick: 'dr_bow' }); ok(r.reason === 'battle', '世界 BOSS 進行中：不能開', r)
    await end(KP, evr, 'fail', [[1, 1]])
    r = await call(D.u, D.d, 'wbx_open', { p_rev: (await sv(D.u)).rev, p_rid: rid(), p_box: 'wbwbox', p_pick: 'dr_bow' }); ok(r.ok && r.k === 'dr_bow', '結束後可以開（訪客、一般玩家都一樣）', r.k)
    // 同時送兩次不同編號、只有一個箱子
    const X = await mk(); await give(X.u, 'wbwbox', 1); const sx = await sv(X.u)
    const two = await Promise.all([call(X.u, X.d, 'wbx_open', { p_rev: sx.rev, p_rid: rid(), p_box: 'wbwbox', p_pick: 'dr_bow' }), call(X.u, X.d, 'wbx_open', { p_rev: sx.rev, p_rid: rid(), p_box: 'wbwbox', p_pick: 'dr_blade' })])
    const dx = (await sv(X.u)).data; ok(two.filter((q) => q.ok).length === 1 && cnt(dx, 'dr_bow') + cnt(dx, 'dr_blade') === 1 && cnt(dx, 'wbwbox') === 0, '一個箱子同時送兩次：只開出一件', two.map((q) => q.ok || q.reason))
}
// ── 7. 存檔不能憑空多出或弄丟箱子；GM 信件鎖；權限
{
    const G = await mk(); await give(G.u, 'wbabox', 2); let b = await sv(G.u)
    const more = JSON.parse(JSON.stringify(b.data)); more.bag[more.bag.findIndex((x) => !x)] = { k: 'wbwbox', n: 3 }; for (const x of more.bag) if (x && x.k === 'wbabox') x.n = 9
    await call(G.u, G.d, 'save_put', { p_data: more, p_rev: b.rev }); let a = (await sv(G.u)).data
    ok(cnt(a, 'wbwbox') === 0 && cnt(a, 'wbabox') === 2, '存檔上憑空多出的箱子被拿掉', [cnt(a, 'wbwbox'), cnt(a, 'wbabox')])
    b = await sv(G.u); const less = JSON.parse(JSON.stringify(b.data)); less.bag = less.bag.map((x) => (x && x.k === 'wbabox' ? null : x))
    await call(G.u, G.d, 'save_put', { p_data: less, p_rev: b.rev }); a = (await sv(G.u)).data
    const kept = cnt(a, 'wbabox') + ((await q1(`select coalesce(sum((x ->> 'n')::int), 0)::int n from public.mails m, jsonb_array_elements(m.items) x where m.user_id = $1 and x ->> 'k' = 'wbabox'`, [G.u])).n)
    ok(kept === 2, '存檔上弄丟的箱子被補回（背包或代為保管的信）', kept)
    const gm = await mk('gm'), pl = await mk()
    await setEx(['on', 'prod'], 'tester')
    let r = await call(gm.u, gm.d, 'gm_mail_send', { p_target: 'all', p_user: null, p_sender: '營運', p_title: 't', p_body: 'b', p_items: [{ k: 'wbwbox', n: 1 }] }); ok(r._err, '正式開放前：古龍寶箱不能寄給全體', r.message || r._err)
    r = await call(gm.u, gm.d, 'gm_mail_send', { p_target: 'one', p_user: pl.u, p_sender: '營運', p_title: 't', p_body: 'b', p_items: [{ k: 'wbabox', n: 1 }] }); ok(r._err, '正式開放前：不能寄給一般玩家', r.message || r._err)
    r = await call(gm.u, gm.d, 'gm_mail_send', { p_target: 'one', p_user: gm.u, p_sender: '營運', p_title: '箱子測試', p_body: 'b', p_items: [{ k: 'wbwbox', n: 1 }, { k: 'wbabox', n: 1 }] }); ok(!r._err, '可以寄給單一 GM／測試帳號（驗收用）', r._err ? r : undefined)
    r = await call(pl.u, pl.d, 'wbx_open', { p_rev: (await sv(pl.u)).rev, p_rid: rid(), p_box: 'wbwbox', p_pick: 'dr_sword' }); ok(r.reason === 'off', '只開放測試玩家時，一般玩家不能開箱', r)
    for (const [fn, a2] of [['_pet_grant', { p_uid: pl.u, p_env: 'prod', p_k: 'wp_drake', p_src: 'x' }], ['_wb_ex_roll', { p_env: 'prod' }], ['_wbx_view', { p_role: 'gm', p_env: 'prod' }], ['_wbx_lc', { p_lc: {} }]]) {
        const q = await rpc(pl.u, fn, a2, PROD, pl.d.sid, pl.d.ctx); ok(q.status !== 200, `玩家不能直接呼叫內部函式 ${fn}`, q.status)
    }
    ok((await q1(`select count(*)::int n from public.pets where user_id = $1`, [pl.u])).n === 0, '沒有憑空得到寵物')
}
console.log(fail ? `\n${fail} 項失敗` : '\n全部通過')
process.exit(fail ? 1 : 0)
