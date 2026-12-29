// 第二章團本「永夜聖所・巫妖王」的伺服器規則測試（PGlite，schema.sql＋loot.sql）
//   node tools/test-raid2.mjs
// 驗證：各團本自己的開關（boss.<id>.on）——沒開放的站別／角色看不到、開不了房、匹配不到、進不了隊伍；第一章哥布林王不受影響；
//   入場資格＝亡骨墓穴地獄；結算沿用 raid_end（掉落來自亡骨墓穴終局王的掉落池、通關道具、每週次數共用）；內部函式不對外；更新檔與還原檔可重複執行。
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const { db, rpc, user } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 700)) } else console.log('✓ ' + msg) }
const BETA = 'beta.348.0', PROD = 'prod.348.0'
const call = async (uid, fn, args = {}, cl = BETA) => { const r = await rpc(uid, fn, args, cl); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const one = async (q, a) => (await db.query(q, a)).rows[0]
const mkSave = (o = {}) => ({ ep: 1, gold: 100, dia: 0, bag: Array(48).fill(null), eq: {}, box: [], uid: 0, gift: {}, meta: {}, ...o })
const setSave = (uid, d) => db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [uid, JSON.stringify(d)])
const ep0 = (await one(`select v from public.game_config where k = 'epoch'`))?.v ?? 1, ep = typeof ep0 === 'number' ? ep0 : 1
const mk = async (name, role, dgs) => {
    const u = await user(name + '@example.com')
    await call(u, 'account_bootstrap'); await call(u, 'save_put', { p_data: mkSave({ ep }), p_rev: 0 })
    await setSave(u, mkSave({ name, cls: 'knight', ep }))
    await db.query(`update public.profiles set name = $2, role = $3 where id = $1`, [u, name, role || 'tester'])
    for (const dg of dgs || ['goblin', 'crypt']) await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, $2, 0), ($1, $2, 1), ($1, $2, 2) on conflict do nothing`, [u, dg])
    return u
}
const cfgSet = (path, val) => db.query(`update public.game_config set v = jsonb_set(v, $1::text[], $2::jsonb, true) where k = 'raid'`, [path, JSON.stringify(val)])
const leave = async (us, cl = BETA) => { for (const u of us) await call(u, 'raid_set', { p_op: 'leave' }, cl) }

const cfg = (await one(`select v from public.game_config where k = 'raid'`)).v
ok(cfg.boss.lichlord && cfg.boss.lichlord.on.prod === 'off' && cfg.boss.lichlord.on.beta === 'tester', '設定：boss.lichlord 存在，正式站 off、Beta 測試者', cfg.boss.lichlord)
ok(cfg.boss.lichlord.pq[5] === 0 && JSON.stringify(cfg.boss.lichlord.pq) === '[0,0,80,10,3,0]' && JSON.stringify(cfg.boss.gobking.pq) === '[0,0,50,6,1,0]' && cfg.boss.lichlord.dg === 'crypt' && cfg.boss.lichlord.need.dg === 'crypt', '設定：掉落池＝亡骨墓穴終局王、金裝機率 0、入場資格＝亡骨墓穴地獄')
ok(!cfg.boss.gobking.on, '第一章哥布林王沒有自己的開關（跟著團本總開關）')

const A = await mk('ra'), B = await mk('rb'), G = await mk('rg', 'tester', ['goblin']), P = await mk('rp', 'player')
// Beta 測試者
let r = await call(A, 'raid_state')
ok(r.ok && r.cfg.boss.lichlord && r.cfg.boss.gobking && r.unl.lichlord === true, 'Beta 測試者（通關亡骨墓穴地獄）：看得到兩個團本、巫妖王已解鎖', r.cfg && Object.keys(r.cfg.boss))
ok(r.cfg.boss.lichlord.on === undefined, '回傳給用戶端的設定不含開關內容')
r = await call(G, 'raid_state'); ok(r.ok && r.cfg.boss.lichlord && r.unl.lichlord === false && r.unl.gobking === true, '只通關哥布林地獄：看得到巫妖王但未解鎖', r.unl)
r = await call(G, 'raid_create', { p_boss: 'lichlord', p_pub: false }); ok(!r.ok && r.reason === 'need', '未解鎖：不能建立巫妖王隊伍', r)
r = await call(G, 'raid_match', { p_boss: 'lichlord' }); ok(!r.ok && r.reason === 'need', '未解鎖：不能匹配巫妖王', r)
r = await call(A, 'raid_create', { p_boss: 'lichlord', p_pub: true }); ok(r.ok && r.room && r.room.boss === 'lichlord', '測試者建立巫妖王隊伍', r)
const room = r.room.id, code = r.room.code
r = await call(G, 'raid_join', { p_room: null, p_code: code }); ok(!r.ok && (r.reason === 'need' || r.reason === 'tneed'), '未解鎖的人不能用代碼加入', r)
// 把團本總開關開給所有人（模擬另一站已經公開第一章）：一般玩家仍然碰不到巫妖王
await cfgSet('{on}', { prod: 'all', beta: 'all' })
r = await call(P, 'raid_state'); ok(r.ok && r.cfg.boss.gobking && !r.cfg.boss.lichlord && !('lichlord' in r.unl), 'Beta 一般玩家：只看得到哥布林王', r.cfg && Object.keys(r.cfg.boss))
r = await call(P, 'raid_create', { p_boss: 'lichlord', p_pub: false }); ok(!r.ok && r.reason === 'bad', 'Beta 一般玩家：不能建立巫妖王隊伍', r)
r = await call(P, 'raid_match', { p_boss: 'lichlord' }); ok(!r.ok && r.reason === 'bad', 'Beta 一般玩家：不能匹配巫妖王', r)
r = await call(P, 'raid_join', { p_room: null, p_code: code }); ok(!r.ok && r.reason === 'off', 'Beta 一般玩家：不能用代碼加入巫妖王隊伍', r)
r = await call(P, 'raid_join', { p_room: room, p_code: null }); ok(!r.ok && r.reason === 'off', 'Beta 一般玩家：不能從隊伍列表加入', r)
r = await call(P, 'raid_create', { p_boss: 'gobking', p_pub: false }); ok(r.ok && r.room.boss === 'gobking', 'Beta 一般玩家：哥布林王照常', r)
await leave([P])
// 正式站（共用同一個資料庫）：測試者、一般玩家都碰不到
for (const [u, who] of [[A, '測試者'], [P, '一般玩家']]) {
    r = await call(u, 'raid_state', {}, PROD); ok(r.ok && r.cfg.boss.gobking && !r.cfg.boss.lichlord, `正式站${who}：看不到巫妖王`, r.cfg && Object.keys(r.cfg.boss))
    r = await call(u, 'raid_create', { p_boss: 'lichlord', p_pub: false }, PROD); ok(!r.ok && r.reason === 'bad', `正式站${who}：不能建立巫妖王隊伍`, r)
    r = await call(u, 'raid_match', { p_boss: 'lichlord' }, PROD); ok(!r.ok && r.reason === 'bad', `正式站${who}：不能匹配巫妖王`, r)
}
r = await call(B, 'raid_join', { p_room: null, p_code: code }, PROD); ok(!r.ok, '正式站：不能用代碼加入 Beta 的巫妖王隊伍', r)
r = await call(P, 'raid_create', { p_boss: 'gobking', p_pub: false }, PROD); ok(r.ok, '正式站：哥布林王照常', r); await leave([P], PROD)
// 內部函式不對外
r = await call(A, '_raid_bon', { p_uid: A, p_boss: 'lichlord' }); ok(r._err, '_raid_bon 不能從用戶端呼叫', r)
// 完整流程：兩人開戰 → 結算
r = await call(B, 'raid_join', { p_room: null, p_code: code }); ok(r.ok && r.room.mem.length === 2, '第二位測試者加入', r)
await call(B, 'raid_set', { p_op: 'ready' })
r = await call(A, 'raid_start'); ok(r.ok && r.room.state === 'run' && r.room.key, '開戰', r)
ok((await one(`select count(*)::int c from public.raid_members m join public.saves s on s.user_id = m.user_id where m.room = $1 and m.live and s.data -> 'eq' = '{}'::jsonb and not s.data ? 'job'`, [r.room.id])).c >= 2, '沒有穿裝備、沒有 JOB 等級也能開戰：建議裝備不是入場條件（P1-05F）')
const sa = r.room.me, sb = (await call(B, 'raid_state')).room.me
r = await call(A, 'raid_end', { p_room: room, p_res: 'win', p_t: 60, p_act: [sa, sb], p_rev: 0 }); ok(!r.ok || r.wait || !r.win, '戰鬥時間低於下限（tmin 75）：不結算成勝利', r)
await db.query(`update public.raid_rooms set started_at = now() - make_interval(secs => 300) where id = $1`, [room])
const ra = await call(A, 'raid_end', { p_room: room, p_res: 'win', p_t: 300, p_act: [sa, sb], p_rev: 0 })
const rb = await call(B, 'raid_end', { p_room: room, p_res: 'win', p_t: 300, p_act: [sa, sb], p_rev: 0 })
const fin = rb.ok && !rb.wait ? rb : await call(B, 'raid_end', { p_room: room, p_res: 'win', p_t: 300, p_act: [sa, sb], p_rev: 0 })
const fa = await call(A, 'raid_end', { p_room: room, p_res: 'win', p_t: 300, p_act: [sa, sb], p_rev: 0 })
ok(fin.ok && fin.win && fa.ok && fa.win, '兩人回報勝利：結算成功', { ra, fin, fa })
ok(Array.isArray(fa.bag) && fa.bag.some((x) => x[0] === 'purse2'), '通關道具：一定有大金幣袋', fa.bag)
ok((fa.items || []).every((k) => /^c_/.test(k)) && (fin.items || []).every((k) => /^c_/.test(k)), '裝備只來自亡骨墓穴的掉落池', [fa.items, fin.items])
ok(fa.test === true, 'Beta：掉落只作展示', fa.test)
const wkA = await one(`select free, paid from public.raid_week where user_id = $1 and env = 'beta' and wk = public._raid_wk()`, [A]); ok(wkA && wkA.free === 1, '每週次數和其他團本共用（用掉 1 次免費）', wkA)
// 掉落池抽樣：1000 次只會出藍／紫／紅
{ const q = await one(`with c as (select public._cfg() as lc), g as (select public._gear_g2(c.lc -> 'dg' -> 'crypt', c.lc) as d, c.lc from c), r as (select public._gear_pick(g.d -> 'lord', g.d -> 'all', '[0,0,80,10,3,0]'::jsonb, g.lc, 'knight') as k, g.lc from g, generate_series(1, 1500))
    select count(*) filter (where k is not null) as hit, count(*) filter (where k is not null and k !~ '^c_') as bad, min((lc -> 'items' -> k ->> 'q')::integer) as qmin, max((lc -> 'items' -> k ->> 'q')::integer) as qmax, count(*) filter (where (lc -> 'items' -> k ->> 'q')::integer = 4) as red from r`).catch((e) => ({ err: String(e) }))
  ok(q && !q.err && +q.bad === 0 && +q.qmin >= 2 && +q.qmax <= 4 && +q.hit > 1320 && +q.hit < 1460 && +q.red > 15 && +q.red < 90, '掉落抽樣 1500 次：約九成三掉裝（紅約 3%）、只有藍／紫／紅、沒有金裝', q) }
// 更新檔與還原檔：可重複執行
const P1 = fs.readFileSync(new URL('../supabase/patch-raid2.sql', import.meta.url), 'utf8').replace(/\r\n/g, '\n'), P0 = fs.readFileSync(new URL('../supabase/patch-raid2-rollback.sql', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const run = async (sql) => { try { await db.exec(sql); return '' } catch (e) { return String(e.message || e) } }
ok(!(await run(P0)), '還原檔可以執行'); ok(!(await run(P0)), '還原檔可以重複執行')
r = await call(A, 'raid_state'); ok(r.ok && !r.cfg.boss.lichlord && r.cfg.boss.gobking, '還原後：巫妖王消失、哥布林王照常', r.cfg && Object.keys(r.cfg.boss))
r = await call(A, 'raid_create', { p_boss: 'lichlord', p_pub: false }); ok(!r.ok && r.reason === 'bad', '還原後：不能建立巫妖王隊伍', r)
ok(!(await run(P1)), '更新檔可以執行'); ok(!(await run(P1)), '更新檔可以重複執行')
r = await call(A, 'raid_state'); ok(r.ok && r.cfg.boss.lichlord, '重新套用後：巫妖王回來了')
r = await call(A, '_raid_bon', { p_uid: A, p_boss: 'lichlord' }); ok(r._err, '重新套用後 _raid_bon 仍不對外', r)
// 正式開放（release-raid2.sql）與還原
{ const R1 = fs.readFileSync(new URL('../supabase/release-raid2.sql', import.meta.url), 'utf8').replace(/\r\n/g, '\n'), R0 = fs.readFileSync(new URL('../supabase/release-raid2-rollback.sql', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const PR = 'prod.349.0'
  await cfgSet('{on}', { prod: 'all', beta: 'tester' }); await cfgSet('{boss,lichlord,pq}', [0, 0, 50, 8, 1.5, 0])
  r = await call(P, 'raid_state', {}, PR); ok(r.ok && !r.cfg.boss.lichlord && r.cfg.boss.gobking, '開放前：正式站一般玩家只看得到哥布林王', r.cfg && Object.keys(r.cfg.boss))
  ok(!(await run(R1)), '發布檔可以執行'); ok(!(await run(R1)), '發布檔可以重複執行')
  const c2 = (await one(`select v from public.game_config where k = 'raid'`)).v
  ok(c2.boss.lichlord.on.prod === 'all' && c2.boss.lichlord.on.beta === 'tester' && JSON.stringify(c2.boss.lichlord.pq) === '[0,0,80,10,3,0]' && c2.cv.prod === 349 && JSON.stringify(c2.boss.gobking.pq) === '[0,0,50,6,1,0]' && !c2.boss.gobking.on, '發布後的設定：巫妖王正式站 all、掉落 80／10／3、最低版本 349；哥布林王不變', c2.cv)
  r = await call(P, 'raid_state', {}, PR); ok(r.ok && r.cfg.boss.lichlord && r.unl.lichlord === true && r.unl.gobking === true, '發布後：正式站一般玩家（通關亡骨墓穴地獄）看得到並已解鎖兩個團本', r.unl)
  r = await call(P, 'raid_state', {}, 'prod.348.0'); ok(!r.ok || r.reason === 'old' || (r.cfg && r.cfg.cv > 348) || r.old, '舊版頁面（348）會被要求更新', { ok: r.ok, reason: r.reason })
  r = await call(P, 'raid_create', { p_boss: 'lichlord', p_pub: false }, PR); ok(r.ok && r.room.boss === 'lichlord', '正式站一般玩家可以建立巫妖王隊伍', r); await leave([P], PR)
  r = await call(P, 'raid_create', { p_boss: 'gobking', p_pub: false }, PR); ok(r.ok && r.room.boss === 'gobking', '正式站一般玩家可以建立哥布林王隊伍', r); await leave([P], PR)
  const P2 = await mk('rq', 'player', ['goblin'])
  r = await call(P2, 'raid_create', { p_boss: 'lichlord', p_pub: false }, PR); ok(!r.ok && r.reason === 'need', '沒通關亡骨墓穴地獄：不能建立巫妖王隊伍', r)
  ok(!(await run(R0)), '發布還原檔可以執行'); ok(!(await run(R0)), '發布還原檔可以重複執行')
  r = await call(P, 'raid_state', {}, PR); ok(r.ok && !r.cfg.boss.lichlord && r.cfg.boss.gobking, '還原後：正式站看不到巫妖王、哥布林王照常', r.cfg && Object.keys(r.cfg.boss))
  r = await call(A, 'raid_state'); ok(r.ok && r.cfg.boss.lichlord, '還原後：Beta 測試者仍看得到巫妖王')
  ok(!(await run(R1)), '還原後可以重新發布') }
console.log(`\n${n - fails}/${n} 通過`); process.exit(fails ? 1 : 0)
