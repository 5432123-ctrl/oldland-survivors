// 擺攤的真正並發測試：每個請求是一個獨立的 psql 程序（獨立的資料庫連線與交易），在真的 PostgreSQL 上同時執行。
//   需要一台已載入 supabase/schema.sql＋loot.sql 的 PostgreSQL（不能用 PGlite：PGlite 只有一條連線）。
//   2026-12-28（P0-13）：成交改用鑽石，租金仍是金幣。node tools/test-p0-d-concurrency.mjs 會自建資料庫並跑這一支
//   PGBIN=<psql 所在資料夾> PGPORT=54420 node tools/test-stall-concurrency.mjs
// 兩種「同時」：
//   重疊：第一個交易拿到鎖之後停 2 秒才提交，第二個交易在這段時間內開始 → 一定撞在一起，驗證排隊之後看到的結果
//   亂序：一次啟動多個連線、不刻意等待，重複多輪 → 驗證任意交錯下的不變量（不重複扣款、不複製、不遺失、不超賣、不重疊）
import { spawn } from 'node:child_process'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG
const PSQL = (process.env.PGBIN ? process.env.PGBIN + '/' : '') + 'psql', PORT = process.env.PGPORT || '54420'
const CL = 'beta.109.0'
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 700)) } else console.log('✓ ' + msg) }
const lit = (v) => v === null || v === undefined ? 'null' : typeof v === 'number' ? String(v) : `'${(typeof v === 'string' ? v : JSON.stringify(v)).replace(/'/g, "''")}'`
const run = (sql) => new Promise((res) => {
    const p = spawn(PSQL, ['-h', 'localhost', '-p', PORT, '-U', 'postgres', '-At', '-v', 'ON_ERROR_STOP=1', '-f', '-'], { env: { ...process.env, PGCLIENTENCODING: 'UTF8' } })
    let out = '', err = ''; p.stdout.on('data', (d) => { out += d }); p.stderr.on('data', (d) => { err += d })
    p.on('close', () => res({ out: out.split(String.fromCharCode(13)).join(''), err })); p.stdin.end(sql)
})
const q = async (sql) => { const r = await run(sql); if (r.err.includes('ERROR')) throw new Error(r.err + '\n' + sql.slice(0, 300)); return r.out.trim() }
const qj = async (sql) => JSON.parse((await q(`select coalesce(json_agg(t), '[]')::text from (${sql}) t`)) || '[]')
// 以某個玩家的身分呼叫 RPC（一個獨立連線＋交易）；hold：拿到結果後在同一個交易裡再停幾秒才提交（讓鎖保持住）
const rpc = async (uid, fn, args = {}, hold = 0) => {
    const call = `public.${fn}(${Object.entries(args).map(([k, v]) => `${k} => ${lit(v)}`).join(', ')})`
    const r = await run(`begin;
select set_config('request.jwt.sub', ${lit(uid)}, true), set_config('request.headers', ${lit({ 'x-ol-client': CL })}, true);
set local role authenticated;
select 'R:' || to_jsonb(${call})::text;
${hold ? `select pg_sleep(${hold});` : ''}
commit;`)
    const line = r.out.split('\n').find((l) => l.startsWith('R:'))
    return line ? JSON.parse(line.slice(2)) : { _err: (r.err.match(/ERROR:\s*(.*)/) || [])[1] || r.err.trim() }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const mkSave = (o = {}) => ({ ep: 1, gold: 100, dia: 0, bag: Array(C.bag).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: '勇者', ...o })
const bagOf = (items) => { const b = Array(C.bag).fill(null); items.forEach((o, i) => { b[i] = o }); return b }
const G3 = Object.keys(C.items).find((k) => C.items[k].sell && C.items[k].q === 3 && !C.items[k].c)
let seq = 0; const RUN = Date.now().toString(36).slice(-4)
const user = async (role, name, save) => {
    const id = (await q(`insert into auth.users (email) values ('c${++seq}-${Date.now()}@x') returning id`)).split('\n')[0]
    await rpc(id, 'account_bootstrap', {}); const sp = await rpc(id, 'save_put', { p_data: mkSave(), p_rev: 0 }); if (sp._err) throw new Error(sp._err)
    await q(`update public.profiles set role = ${lit(role)}, name = ${lit(name + RUN + seq)} where id = ${lit(id)}; update public.saves set data = ${lit(save)}::jsonb, rev = rev + 1 where user_id = ${lit(id)};`)
    return id
}
const save = async (u) => (await qj(`select data, rev from public.saves where user_id = ${lit(u)}`))[0]
const rev = async (u) => (await save(u)).rev
const clean = () => q(`delete from public.stall_sales where true; delete from public.stall_items where true; delete from public.stalls where true; delete from public.mails where true;`)
const open = async (u, items, x, y, hold = 0, r) => rpc(u, 'stall_open', { p_name: '並發小舖', p_x: x, p_y: y, p_tint: 1, p_items: items, p_rev: r ?? await rev(u), p_cur: 'dia' }, hold)
const buy = async (u, item, price, hold = 0, r) => rpc(u, 'stall_buy', { p_item: item, p_price: price, p_rev: r ?? await rev(u), p_cur: 'dia' }, hold)
const bagHas = (d, k, pred = () => true) => (d.bag || []).filter((o) => o && o.k === k && pred(o)).length
const goldSum = async () => +(await q(`select coalesce(sum((data ->> 'gold')::numeric), 0) from public.saves`))
const diaSum = async () => +(await q(`select coalesce(sum((data ->> 'dia')::numeric), 0) from public.saves`))
const deadlocks = (rs) => rs.filter((r) => r && r._err && /deadlock/i.test(r._err)).length

const X = 1104, Y = 872, X2 = 1592, Y2 = 1000 // 第三版規則下的合法空地

// ── 1. 兩名買家同時購買同一件商品
await clean()
for (let round = 0; round < 6; round++) {
    const sel = await user('tester', '賣家', mkSave({ gold: 1000, uid: 300, bag: bagOf([{ u: 201, k: G3, e: 3 }]) }))
    const b1 = await user('tester', '買家甲', mkSave({ dia: 5000, uid: 400 })), b2 = await user('tester', '買家乙', mkSave({ dia: 5000, uid: 500 }))
    const op = await open(sel, [{ u: 201, price: 1200 }], X, Y)
    const v = await rpc(b1, 'stall_view', { p_id: op.stall }), item = v.items && v.items[0].id
    const [r1, r2] = await Promise.all([b1, b2].map((u) => rev(u)))
    const g0 = await diaSum()
    // 第 0–2 輪：甲拿到鎖後停 2 秒，乙在這段時間開始（一定重疊）；第 3–5 輪：同時送出，不刻意等待
    const rs = round < 3 ? await Promise.all([buy(b1, item, 1200, 2, r1), wait(400).then(() => buy(b2, item, 1200, 0, r2))]) : await Promise.all([buy(b1, item, 1200, 0, r1), buy(b2, item, 1200, 0, r2)])
    const s1 = await save(b1), s2 = await save(b2), okN = rs.filter((r) => r.ok).length
    const win = rs[0].ok ? s1 : s2, lose = rs[0].ok ? s2 : s1
    const mails = await qj(`select items from public.mails where user_id = ${lit(sel)} and kind = 'stall'`)
    const tag = round < 3 ? '重疊' : '亂序'
    ok(okN === 1 && !deadlocks(rs), `[${tag} ${round + 1}] 同一件商品兩人同時買：只成交一次（另一人：${(rs.find((r) => !r.ok) || {}).reason || JSON.stringify(rs)}）`, rs)
    ok(win.data.dia === 3800 && lose.data.dia === 5000 && bagHas(win.data, G3) === 1 && bagHas(lose.data, G3) === 0, `[${tag} ${round + 1}] 只有成交的人扣 1200、拿到裝備；另一人鑽石與背包不變`, [s1.data.dia, s2.data.dia])
    ok(g0 - (await diaSum()) === 1200 && mails.length === 1, `[${tag} ${round + 1}] 全部玩家鑽石只少 1200（所得在信裡）；賣家只收到一封所得信`, mails)
    await clean()
}

// ── 2. 兩名玩家同時在互相衝突的位置開攤（距離小於間距）
for (let round = 0; round < 6; round++) {
    const a = await user('tester', '攤主甲', mkSave({ gold: 1000, uid: 300, bag: bagOf([{ u: 201, k: G3 }]) })), b = await user('tester', '攤主乙', mkSave({ gold: 1000, uid: 300, bag: bagOf([{ u: 201, k: G3 }]) }))
    const [ra, rb] = await Promise.all([a, b].map((u) => rev(u)))
    const g0 = await goldSum()
    const rs = round < 3 ? await Promise.all([open(a, [{ u: 201, price: 100 }], X, Y, 2, ra), wait(400).then(() => open(b, [{ u: 201, price: 100 }], X + 40, Y + 30, 0, rb))])
        : await Promise.all([open(a, [{ u: 201, price: 100 }], X, Y, 0, ra), open(b, [{ u: 201, price: 100 }], X + 40, Y + 30, 0, rb)])
    const open1 = await qj(`select x, y, user_id from public.stalls where closed_at is null`)
    const loser = rs[0].ok ? b : a, ls = await save(loser)
    const tag = round < 3 ? '重疊' : '亂序'
    ok(rs.filter((r) => r.ok).length === 1 && open1.length === 1 && !deadlocks(rs), `[${tag} ${round + 1}] 衝突位置同時開攤：只有一個開張（另一人：${(rs.find((r) => !r.ok) || {}).reason}）`, rs)
    ok(bagHas(ls.data, G3) === 1 && g0 - (await goldSum()) === 500, `[${tag} ${round + 1}] 沒開成的人：裝備還在背包、沒有扣租金；全部金幣只少一份租金`, ls.data.gold)
    await clean()
}

// ── 3. 購買與收攤同時發生
for (let round = 0; round < 6; round++) {
    const sel = await user('tester', '賣家', mkSave({ gold: 1000, uid: 300, bag: bagOf([{ u: 201, k: G3, e: 2 }, { u: 202, k: G3, e: 7 }]) }))
    const by = await user('tester', '買家', mkSave({ dia: 5000, uid: 400 }))
    const op = await open(sel, [{ u: 201, price: 900 }, { u: 202, price: 2500 }], X2, Y2)
    const v = await rpc(by, 'stall_view', { p_id: op.stall }), it = v.items.find((o) => o.e === 7)
    const rb = await rev(by), rs0 = await rev(sel)
    const closeCall = (hold) => rpc(sel, 'stall_close', {}, hold)
    // 0：先買（停 2 秒）再收攤；1：先收攤（停 2 秒）再買；2–5：同時
    const rs = round === 0 ? await Promise.all([buy(by, it.id, 2500, 2, rb), wait(400).then(() => closeCall(0))])
        : round === 1 ? await Promise.all([wait(400).then(() => buy(by, it.id, 2500, 0, rb)), closeCall(2)])
            : await Promise.all([buy(by, it.id, 2500, 0, rb), closeCall(0)])
    const [rbuy, rclose] = rs
    const bs = await save(by)
    const ret = await qj(`select items from public.mails where user_id = ${lit(sel)} and kind = 'stall'`)
    const retItems = ret.flatMap((m) => (Array.isArray(m.items) ? m.items : [])).filter((o) => o.k === G3)
    const income = ret.flatMap((m) => (Array.isArray(m.items) ? m.items : [])).filter((o) => o.k === 'dia').reduce((a, o) => a + (o.n || 0), 0)
    const bought = bagHas(bs.data, G3, (o) => o.e === 7)
    const total7 = bought + retItems.filter((o) => o.e === 7).length, total2 = retItems.filter((o) => o.e === 2).length
    const tag = round < 2 ? '重疊' : '亂序'
    ok(rclose.ok && !deadlocks(rs), `[${tag} ${round + 1}] 收攤成功（購買結果：${rbuy.ok ? '成交' : rbuy.reason}）`, rs)
    ok(total7 === 1 && total2 === 1, `[${tag} ${round + 1}] 每件商品只存在一處：+7 在買家背包或返還信其中之一，+2 返還（不複製、不遺失）`, { bought, ret: retItems })
    ok(rbuy.ok ? bs.data.dia === 2500 && income > 0 : bs.data.dia === 5000 && income === 0, `[${tag} ${round + 1}] ${rbuy.ok ? '成交：買家扣 2500、賣家有所得' : '沒成交：買家沒有扣款、賣家沒有所得'}`, { gold: bs.data.dia, income })
    await clean()
}

// ── 4. GM 供應商品不超賣（庫存 3 份、8 人同時搶）
for (let round = 0; round < 3; round++) {
    const gm = await user('gm', 'GM', mkSave())
    const buyers = []; for (let i = 0; i < 8; i++) buyers.push(await user('tester', '搶購' + i, mkSave({ dia: 5000, uid: 400 })))
    const gs = await rpc(gm, 'gm_stall_open', { p_name: '供應', p_owner: '旅行商人', p_x: X, p_y: Y, p_tint: 2, p_hours: 2, p_cur: 'dia', p_items: [{ k: 'stone', n: 10, price: 700, qty: 3 }] })
    const v = await rpc(buyers[0], 'stall_view', { p_id: gs.stall }), it = v.items[0].id
    const revs = await Promise.all(buyers.map((u) => rev(u)))
    const g0 = await diaSum()
    const rs = await Promise.all(buyers.map((u, i) => buy(u, it, 700, round === 0 && i === 0 ? 2 : 0, revs[i])))
    const st = (await qj(`select qty, sold_n, state from public.stall_items where id = ${it}`))[0]
    const sales = +(await q(`select count(*) from public.stall_sales where item_id = ${it}`))
    const stones = (await Promise.all(buyers.map((u) => save(u)))).reduce((a, s) => a + (s.data.bag || []).filter((o) => o && o.k === 'stone').reduce((b, o) => b + (o.n || 1), 0), 0)
    ok(rs.filter((r) => r.ok).length === 3 && !deadlocks(rs), `[第 ${round + 1} 輪] GM 庫存 3 份、8 人同時買：剛好 3 人成交（其他：${[...new Set(rs.filter((r) => !r.ok).map((r) => r.reason || r._err))].join('、')}）`, rs)
    ok(st.sold_n === 3 && sales === 3 && stones === 30, `[第 ${round + 1} 輪] 售出 3、成交紀錄 3 筆、買家共拿到 30 個強化石（不超賣、不複製）`, { st, sales, stones })
    ok(g0 - (await diaSum()) === 2100, `[第 ${round + 1} 輪] 鑽石總量剛好少 2100（3×700，全額回收、沒成交的人沒有扣款）`)
    await clean()
}
// ── 5. v1.9.0 整包道具（破碎精華、祝福強化石）：兩人同時買同一包、購買與收攤同時（需要 bless 已開放：loot 含 bless 設定、game_config bless.on.prod = all）
if ((await q(`select coalesce((select v -> 'on' ->> 'prod' from public.game_config where k = 'bless'), '') || '/' || (select (v ? 'bless')::text from public.game_config where k = 'loot')`)) === 'all/true') {
    const sh = (d, k) => [...(d.bag || []), ...(d.box || [])].reduce((a, o) => a + (o && o.k === k ? o.n || 1 : 0), 0)
    for (let round = 0; round < 4; round++) {
        const sel = await user('tester', '賣家', mkSave({ gold: 1000, uid: 300, bag: bagOf([{ u: 201, k: 'shard', n: 120 }, { u: 202, k: 'bstone', n: 10 }]) }))
        const b1 = await user('tester', '買家甲', mkSave({ dia: 50000, uid: 400 })), b2 = await user('tester', '買家乙', mkSave({ dia: 50000, uid: 500 }))
        const op = await open(sel, [{ k: 'shard', n: 100, price: 5000 }, { k: 'bstone', n: 10, price: 20000 }], X, Y)
        if (!op.ok) { ok(false, '整包上架', op); break }
        const v = await rpc(b1, 'stall_view', { p_id: op.stall }), pk = v.items && v.items.find((o) => o.k === 'shard'), bk = v.items && v.items.find((o) => o.k === 'bstone')
        const [r1, r2] = await Promise.all([b1, b2].map((u) => rev(u)))
        const rs = round < 2 ? await Promise.all([buy(b1, pk.id, 5000, 2, r1), wait(400).then(() => buy(b2, pk.id, 5000, 0, r2))]) : await Promise.all([buy(b1, pk.id, 5000, 0, r1), buy(b2, pk.id, 5000, 0, r2)])
        const s1 = await save(b1), s2 = await save(b2), tag = round < 2 ? '重疊' : '亂序'
        ok(rs.filter((r) => r.ok).length === 1 && !deadlocks(rs) && sh(s1.data, 'shard') + sh(s2.data, 'shard') === 100 && s1.data.dia + s2.data.dia === 95000, `[${tag} ${round + 1}] 精華整包兩人同時買：只成交一次、只有一人拿到 100 個、只扣一次`, rs)
        // 祝福石整包：購買與收攤同時（偶數輪先買、奇數輪先收攤）
        const rb = await rev(b1), hold = round < 2 ? 2 : 0
        const rs2 = round % 2
            ? await Promise.all([wait(hold ? 400 : 0).then(() => buy(b1, bk.id, 20000, 0, rb)), rpc(sel, 'stall_close', {}, hold)])
            : await Promise.all([buy(b1, bk.id, 20000, hold, rb), wait(hold ? 400 : 0).then(() => rpc(sel, 'stall_close', {}, 0))])
        const sb = await save(b1), ret = await qj(`select items from public.mails where user_id = ${lit(sel)} and kind = 'stall'`)
        const back = ret.flatMap((m) => (Array.isArray(m.items) ? m.items : [])).filter((o) => o.k === 'bstone').reduce((a, o) => a + (o.n || 1), 0)
        const ss = await save(sel)
        ok((rs2[1].ok || (rs2[0].ok && rs2[1].reason === 'none')) && !deadlocks(rs2) && sh(sb.data, 'bstone') + back === 10 && sh(ss.data, 'shard') === 20, `[${tag} ${round + 1}] 祝福石整包購買與收攤同時（${rs2[0].ok ? '成交' : rs2[0].reason}）：10 顆只在買家或返還信其中一處`, { close: rs2[1], back, got: sh(sb.data, 'bstone'), sel: sh(ss.data, 'shard') })
        await clean()
    }
} else console.log('（略過整包道具並發：這個資料庫還沒開放祝福強化）')

console.log(`\n${n - fails}/${n} 通過${fails ? `，${fails} 失敗` : ''}`)
process.exit(fails ? 1 : 0)
