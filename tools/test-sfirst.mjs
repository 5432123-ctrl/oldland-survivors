// 全服首殺（第四章起，schema.sql「全服首殺」@sfirst）的自動測試：在 PGlite 裡跑 schema.sql＋loot.sql＋loot-beta.sql。
//   node tools/test-sfirst.mjs
// 驗證：通關結算寫入首殺與廣播（伺服器的名稱／職業／秒數）、同一站同一難度只有一筆、正式站只算一般玩家、Beta 站測試帳號照記、
//       偽造（沒有擊殺終局王卻回報通關、直接呼叫內部函式、直接寫表、測試場次、停權）都不會產生紀錄、沒有 sf1 的副本不記、讀取只看自己的站。
import { boot } from './pg-mock.mjs'
const { db, rpc, user } = await boot({ beta: true })
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 600)) } else console.log('✓ ' + msg) }
const BETA = 'beta.304.1', PROD = 'prod.304.1'
const call = async (uid, fn, args, cl) => { const r = await rpc(uid, fn, args, cl); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const mkSave = () => ({ ep: 1, gold: 0, bag: Array(40).fill(null), eq: {}, box: [], uid: 0, gift: {}, meta: {} })
const mk = async (mail, role, nm) => {
    const u = await user(mail); await call(u, 'account_bootstrap', {}); await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 })
    await db.query(`update public.profiles set role = $2, name = $3 where id = $1`, [u, role, nm])
    await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, 'castle', 0), ($1, 'forge', 0) on conflict do nothing`, [u])
    return u
}
// 第四章的設定只在 loot_beta（測試）；一般玩家的正式設定模擬「公開後」：把 forge 複製進 loot
await db.query(`update public.game_config set v = jsonb_set(v, '{dg,forge}', (select b.v -> 'dg' -> 'forge' from public.game_config b where b.k = 'loot_beta')) where k = 'loot'`)
const T1 = await mk('t1@example.com', 'tester', '測試甲'), T2 = await mk('t2@example.com', 'tester', '測試乙')
const P1 = await mk('p1@example.com', 'player', '玩家甲'), P2 = await mk('p2@example.com', 'player', '玩家乙'), PB = await mk('pb@example.com', 'player', '停權者')
const run = async (u, d, cl, o = {}) => {
    const r = await call(u, 'run_start', { p_dungeon: o.dg || 'forge', p_diff: d, p_cls: 'knight' }, cl); if (!r.ok) throw new Error('run_start ' + JSON.stringify(r))
    await db.query(`update public.runs set started_at = now() - ($2 || ' seconds')::interval where id = $1`, [r.run, String(o.el || 400)])
    if (o.test) await db.query(`update public.runs set is_test = true where id = $1`, [r.run])
    if (o.lord !== false) await call(u, 'run_drop', { p_run: r.run, p_src: 'lord' }, cl)
    const rev = (await db.query(`select rev from public.saves where user_id = $1`, [u])).rows[0].rev
    const s = await call(u, 'run_settle', { p_run: r.run, p_rev: rev, p_t: o.t || 99999, p_gold: 0, p_kills: 10, p_won: true, p_hp50: true, p_king: true, p_first: true }, cl)
    return { run: r.run, s }
}
const row = async (env, dg, d) => (await db.query(`select * from public.dg_sfirst where env = $1 and dungeon = $2 and diff = $3`, [env, dg, d])).rows[0]
const bcs = async (k) => (await db.query(`select * from public.world_bc where kind = 'sfirst' and ukey = $1`, [k])).rows

// ── Beta 站：測試帳號照記
{
    const a = await run(T1, 0, BETA), r = await row('beta', 'forge', 0), b = await bcs('sf:beta:forge:0')
    ok(a.s.ok && a.s.sum.won && a.s.sum.sf > 0, 'Beta：測試帳號通關凜冬熔爐・普通 → 結算回傳首殺廣播編號（sum.sf）', a.s.sum)
    ok(r && r.user_id === T1 && r.name === '測試甲' && r.cls === 'knight' && r.run === a.run, 'Beta：紀錄寫入伺服器的名稱、職業、場次', r)
    ok(r && r.secs >= 399 && r.secs <= 402, '秒數是伺服器的時鐘：開場到伺服器記錄終局王倒下（回報 99999 秒，實際約 400 秒）', r && r.secs)
    ok(b.length === 1 && b[0].env === 'beta' && b[0].data.dg === 'forge' && b[0].data.df === 0 && b[0].data.n === '測試甲' && +b[0].id === +a.s.sum.sf, 'Beta：世界廣播一則（kind sfirst、站別 beta、內容是伺服器的紀錄）', b)
    const a2 = await run(T2, 0, BETA)
    ok(a2.s.ok && a2.s.sum.won && !a2.s.sum.sf && (await row('beta', 'forge', 0)).user_id === T1 && (await bcs('sf:beta:forge:0')).length === 1, '第二個通關的人：沒有首殺、不覆蓋、不再廣播', a2.s.sum)
    const g = await call(T2, 'dg_sfirst_get', {}, BETA)
    ok(g.rows && g.rows['forge@0'] && g.rows['forge@0'].n === '測試甲' && g.rows['forge@0'].c === 'knight', 'dg_sfirst_get（Beta）：讀得到 Beta 的首殺', g)
    ok(Object.keys((await call(T2, 'dg_sfirst_get', {}, PROD)).rows).length === 0, 'dg_sfirst_get（正式站）：看不到 Beta 的紀錄')
    ok((await rpc(null, 'dg_sfirst_get', {})).status !== 200, '未登入（anon）不能讀首殺')
}
// ── 正式站：只算一般玩家
{
    const t = await run(T1, 1, PROD)
    ok(t.s.ok && t.s.sum.won && !t.s.sum.sf && !(await row('prod', 'forge', 1)), '正式站：測試帳號通關不算首殺')
    const f = await run(P1, 1, PROD, { el: 200 })
    ok(f.s.ok && !f.s.sum.won && !f.s.sum.sf && !(await row('prod', 'forge', 1)), '偽造：終局王出現前（開場 200 秒）就宣稱擊殺並回報通關 → 伺服器判定沒通關、沒有首殺', f.s.sum)
    const x = await run(P1, 1, PROD, { test: true })
    ok(!(await row('prod', 'forge', 1)), '測試場次（is_test）不記首殺', x.s.sum)
    await db.query(`update public.profiles set banned = true where id = $1`, [PB])
    const p = await run(P2, 1, PROD, { t: 30 }), r = await row('prod', 'forge', 1)
    ok(p.s.sum.sf > 0 && r && r.user_id === P2 && r.name === '玩家乙', '正式站：一般玩家通關 → 首殺與廣播', r)
    ok(r && r.secs >= 399, '偽造：回報 30 秒通關 → 首殺秒數仍是伺服器量到的約 400 秒', r && r.secs)
    const pb = await run(PB, 2, PROD).catch((e) => ({ err: e.message }))
    ok(!(await row('prod', 'forge', 2)), '停權的帳號不會拿到首殺', pb)
    const bb = await bcs('sf:prod:forge:1')
    ok(bb.length === 1 && bb[0].env === 'prod', '正式站：廣播寫在正式站', bb)
    const p1 = await run(P1, 1, PROD)
    ok(!p1.s.sum.sf && (await row('prod', 'forge', 1)).user_id === P2, '正式站：之後通關的人不會取代首殺')
    const og = await run(P1, 0, PROD, { dg: 'goblin' })
    ok(og.s.sum.won && !og.s.sum.sf && !(await db.query(`select 1 from public.dg_sfirst where dungeon = 'goblin'`)).rows.length, '沒有 sf1 的副本（哥布林之夜）不記首殺')
    const g = await call(P1, 'dg_sfirst_get', {}, PROD)
    ok(g.rows['forge@1'] && g.rows['forge@1'].n === '玩家乙' && !g.rows['forge@0'], 'dg_sfirst_get（正式站）：只有正式站的紀錄', g)
}
// ── 下限（dg.sfm）：比設定秒數快的不記錄
{
    await db.query(`update public.game_config set v = jsonb_set(v, '{dg,forge,sfm}', '500') where k = 'loot_beta'`)
    const a = await run(T1, 2, BETA)
    ok(a.s.sum.won && !a.s.sum.sf && !(await row('beta', 'forge', 2)), 'dg.sfm = 500：400 秒的通關不記首殺（照常通關、拿獎勵）', a.s.sum)
    await db.query(`update public.game_config set v = v #- '{dg,forge,sfm}' where k = 'loot_beta'`)
    const b = await run(T1, 2, BETA, { lord: false })
    ok(b.s.sum.won && b.s.sum.sf > 0 && (await row('beta', 'forge', 2)).secs >= 399, '終局王掉落沒送到（斷線）、結算時伺服器補擲：照樣記首殺，秒數＝補擲當下', b.s.sum)
}
// ── 用戶端無法直接寫入或指定首殺
{
    const fake = { p_run: { id: '00000000-0000-0000-0000-000000000001' }, p_secs: 1 }
    ok((await rpc(P1, '_sfirst', fake)).status === 404, '內部函式 _sfirst 不能用 RPC 呼叫')
    const deny = async (q) => { try { await db.transaction(async (tx) => { await tx.query(`select set_config('request.jwt.sub', $1, true)`, [P1]); await tx.exec('set local role authenticated'); await tx.query(q) }); return false } catch (e) { return /permission denied/.test(e.message) } }
    ok(await deny(`select public._sfirst(r, 1) from public.runs r limit 1`), '登入的玩家直接執行 _sfirst → permission denied')
    ok(await deny(`insert into public.dg_sfirst (env, dungeon, diff, user_id, name, secs, run) values ('prod', 'forge', 2, '${P1}', 'x', 1, gen_random_uuid())`), '登入的玩家直接寫入 dg_sfirst → permission denied')
    ok(await deny(`select * from public.dg_sfirst`), '登入的玩家不能直接讀資料表（只能用 dg_sfirst_get）')
}

console.log(`\n${n - fails}／${n} 通過`)
process.exit(fails ? 1 : 0)
