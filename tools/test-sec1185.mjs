// v1.18.5 封測前安全修正的回歸測試（PGlite，本機）：node tools/test-sec1185.mjs
//   1. 副本結算的金幣與一般怪經驗只依實際經過的時間計算；正常 5 分鐘以上的場次和之前完全相同（T-A25）
//   2. 開場次數上限（10 分鐘 12 場）與異常記錄（T-A25）
//   3. 精英判定上限（5 個標準差＋4）與貼著上限的記錄（T-A26）
//   4. 團本結算：多數決、放棄的人自己先結算、掛機判定至少要兩位其他隊員（T-A27）
//   5. 匹配房間由伺服器開戰（T-A28）
import { boot } from './pg-mock.mjs'
const { db, rpc, user, anon } = await boot()
const PROD = 'prod.300.0'
let pass = 0, fail = 0
const ok = (c, m, x) => { if (c) pass++; else { fail++; console.log('✗', m, x === undefined ? '' : JSON.stringify(x).slice(0, 300)) } }
const call = async (uid, fn, args = {}) => { const r = await rpc(uid, fn, args, PROD); return r.status !== 200 ? { _err: r.status, ...r.body } : r.body }
const one = async (q, a) => (await db.query(q, a)).rows[0]
const ep = (await one(`select v from public.game_config where k = 'epoch'`))?.v ?? 1
const mkSave = (o = {}) => ({ ep: typeof ep === 'number' ? ep : 1, gold: 100, dia: 0, bag: Array(48).fill(null), eq: {}, box: [], uid: 0, gift: { novice: 1 }, meta: {}, ...o })
const rev = async (u) => (await one(`select rev from public.saves where user_id = $1`, [u])).rev
const gold = async (u) => (await one(`select data from public.saves where user_id = $1`, [u])).data.gold
const flags = async (u, k) => +(await one(`select coalesce(sum(n), 0)::int n from public.asset_flags where user_id = $1 and kind = $2`, [u, k])).n
const mk = async (name, guest = true) => {
    const u = guest ? await anon() : await user(name + '@ex.com')
    await call(u, 'account_bootstrap'); await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 })
    await db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [u, JSON.stringify(mkSave({ name, cls: 'knight' }))])
    await db.query(`update public.profiles set name = $2, role = 'player' where id = $1`, [u, name])
    return u
}
const back = (t, id, s) => db.query(`update public.${t} set started_at = now() - make_interval(secs => $2) where id = $1`, [id, s])
const start = (u, d = 0) => call(u, 'run_start', { p_dungeon: 'goblin', p_diff: d, p_cls: 'knight' })
const settle = async (u, run, o) => call(u, 'run_settle', { p_run: run, p_rev: await rev(u), p_t: o.t, p_gold: o.gold, p_kills: o.kills ?? 0, p_won: !!o.won, p_hp50: false, p_king: false, p_first: false, p_end: o.end || 'retreat' })
// P0-16：金幣上限由出怪與掉落規則推算（schema.sql 的 _gold_cap；公式本身由 test-p0-b-gold.mjs 驗證）
const capOf = async (secs, d = 0) => +(await one(`select public._gold_cap((c -> 'dg' -> 'goblin') || (c -> 'dg' -> 'goblin' -> 'p2'), $1, $2, $2, 0, 1, c) n from (select public._cfg() c) z`, [d, secs])).n
const coin = async (d) => +(await one(`select public._at(v -> 'dg' -> 'goblin' -> 'coin', $1) c from public.game_config where k = 'loot'`, [d])).c

// ── 1. 結算金幣與經驗依實際經過時間 ──
{
    const A = await mk('quick01')
    const r = await start(A); const g0 = await gold(A)
    const s = await settle(A, r.run, { t: 15, gold: 999999, kills: 999999 })
    ok(s.ok && s.sum.gold === 0 && !(s.sum.job && s.sum.job.xp > 0), '1: 開場立刻結算：金幣與一般怪經驗都是 0', s.sum)
    ok(await gold(A) === g0, '1: 存檔金幣不變')
    // 正常 5 分鐘：最多算到經過時間＋15 秒
    const B = await mk('normal01'); const c0 = await coin(0)
    const r2 = await start(B); await back('runs', r2.run, 300)
    const s2 = await settle(B, r2.run, { t: 9999, gold: 999999 })
    const cap = await capOf(315)
    ok(s2.ok && Math.abs(s2.sum.gold - cap) <= cap * 0.02, `1: 5 分鐘場次的金幣上限（${s2.sum.gold} ≈ ${cap}）`, s2.sum)
    ok(await flags(B, 'gold_cap') >= 1, '1: 超過上限照舊記 gold_cap')
    // 正常金額（上限 30% 以內）不記任何異常
    const C = await mk('normal02'); const r3 = await start(C); await back('runs', r3.run, 400)
    const s3 = await settle(C, r3.run, { t: 400, gold: Math.floor(c0 * 200) })
    ok(s3.ok && s3.sum.gold === Math.floor(c0 * 200) && await flags(C, 'gold_hi') === 0 && await flags(C, 'gold_cap') === 0, '1: 一般金額全額入帳、不記異常', s3.sum)
    // 貼著上限：全額入帳，只記 gold_hi
    const D = await mk('normal03'); const r4 = await start(D); await back('runs', r4.run, 400)
    const capD = await capOf(400), s4 = await settle(D, r4.run, { t: 400, gold: Math.floor(capD * 0.9) })
    ok(s4.ok && s4.sum.gold === Math.floor(capD * 0.9) && await flags(D, 'gold_hi') === 1, '1: 貼著上限：照發，記 gold_hi', { sum: s4.sum, f: await flags(D, 'gold_hi') })
    // 兩分鐘的場次：寬限只有經過時間的一成
    const E = await mk('short01'); const r5 = await start(E); await back('runs', r5.run, 120)
    const s5 = await settle(E, r5.run, { t: 200, gold: 999999 })
    ok(s5.ok && s5.sum.secs <= 132 && s5.sum.gold <= await capOf(133), '1: 2 分鐘場次：時間最多算到 132 秒', s5.sum)
}
// ── 2. 開場次數上限 ──
{
    const A = await mk('rate01'); let okN = 0, last = null
    for (let i = 0; i < 13; i++) { last = await start(A); if (last.ok) okN++ }
    ok(okN === 12 && last.ok === false && last.reason === 'busy', `2: 10 分鐘內第 13 場不開（開了 ${okN} 場）`, last)
    ok(await flags(A, 'run_rate') === 1, '2: 記 run_rate 異常')
    await db.query(`update public.runs set started_at = started_at - interval '11 minutes' where user_id = $1`, [A])
    ok((await start(A)).ok, '2: 10 分鐘後恢復')
}
// ── 3. 精英判定上限 ──
{
    const cap = async (d, el) => +(await one(`select public._elite_cap(v -> 'dg' -> 'goblin', $1, $2) c from public.game_config where k = 'loot'`, [d, el])).c
    ok(await cap(0, 500) === 4 && await cap(1, 500) === 24 && await cap(2, 500) === 33, `3: 整場上限 普通 4／困難 24／地獄 33（${await cap(0, 500)}／${await cap(1, 500)}／${await cap(2, 500)}）`)
    const A = await mk('elite01', false)
    await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, 'goblin', 0), ($1, 'goblin', 1) on conflict do nothing`, [A])
    const r = await start(A, 2); await back('runs', r.run, 500)
    let n = 0; for (let i = 0; i < 40; i++) { const x = await call(A, 'run_drop', { p_run: r.run, p_src: 'gob' }); if (x.ok) n++; else if (x.reason === 'src') break }
    const src = n === 0 ? (await one(`select jsonb_object_keys(v -> 'dg' -> 'goblin' -> 'mobs') k from public.game_config where k = 'loot' limit 1`)).k : 'gob'
    if (n === 0) for (let i = 0; i < 40; i++) { const x = await call(A, 'run_drop', { p_run: r.run, p_src: src }); if (x.ok) n++ }
    ok(n === 33, `3: 地獄 8 分 20 秒最多 33 次精英判定（${n}）`)
    await settle(A, r.run, { t: 500, gold: 0, end: 'dead' })
    ok(await flags(A, 'elite_hi') === 1, '3: 貼著上限的場次記 elite_hi')
}
// ── 4. 團本結算 ──
await db.query(`update public.game_config set v = jsonb_set(jsonb_set(v, '{on}', '{"prod":"all","beta":"tester"}'), '{norw}', '{"on":{"prod":"all","beta":"tester"}}') where k = 'raid'`)
const rcfg = (await one(`select v from public.game_config where k = 'raid'`)).v
const tmin = +rcfg.boss.gobking.tmin || 60
const mkR = async (n) => { const u = await mk(n); await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, 'goblin', 2) on conflict do nothing`, [u]); return u }
async function room(us) {
    let r = await call(us[0], 'raid_create', { p_boss: 'gobking', p_pub: false }); if (!r.ok) throw new Error(JSON.stringify(r))
    for (const u of us.slice(1)) { await call(u, 'raid_join', { p_room: null, p_code: r.room.code }); await call(u, 'raid_set', { p_op: 'ready' }) }
    r = await call(us[0], 'raid_start'); if (!r.ok || r.room.state !== 'run') throw new Error('start ' + JSON.stringify(r))
    const slot = {}; for (const u of us) slot[u] = (await call(u, 'raid_state')).room.me
    return { id: r.room.id, slot }
}
const rend = async (u, rm, res, act) => call(u, 'raid_end', { p_room: rm, p_res: res, p_t: 100, p_act: act, p_rev: await rev(u) })
const fw = (id, s) => db.query(`update public.raid_rooms set first_win = now() - make_interval(secs => $2) where id = $1`, [id, s])
const rres = async (id) => (await one(`select state, result from public.raid_rooms where id = $1`, [id]))
{ // 正常兩人通關
    const A = await mkR('rn1'), B = await mkR('rn2'); const rm = await room([A, B]); await back('raid_rooms', rm.id, 200)
    const a0 = await rend(A, rm.id, 'win', [0, 1]), b = await rend(B, rm.id, 'win', [0, 1]), a = await rend(A, rm.id, 'win', [0, 1])
    ok(a0.wait && a.win && !a.afk && b.win && !b.afk && (await rres(rm.id)).result === 'win', '4: 兩人都回報通關：通關、兩人都有獎勵', { a, b })
}
{ // 兩人隊：另一人當掉沒回報 → 10 秒後通關
    const A = await mkR('rc1'), B = await mkR('rc2'); const rm = await room([A, B]); await back('raid_rooms', rm.id, 200)
    let a = await rend(A, rm.id, 'win', [0, 1]); ok(a.wait, '4: 兩人隊一人回報：先等隊友')
    await fw(rm.id, 11); a = await rend(A, rm.id, 'win', [0, 1])
    ok(a.win && (await rres(rm.id)).result === 'win', '4: 隊友沒回報，10 秒後判定通關')
    const b = await rend(B, rm.id, 'win', [0, 1])
    ok(b.win && !b.afk, '4: 兩人隊裡一個人的說法不會讓隊友被判掛機', b)
}
{ // 兩人隊：一人放棄 → 只結算他自己，另一人之後通關
    const A = await mkR('rf1'), B = await mkR('rf2'); const rm = await room([A, B]); await back('raid_rooms', rm.id, 5)
    const a = await rend(A, rm.id, 'fail', [])
    ok(a.ok && a.win === false && (await rres(rm.id)).state === 'run', '4: 一人回報失敗：他自己結算失敗，隊伍繼續', { a, r: await rres(rm.id) })
    await back('raid_rooms', rm.id, 200); await db.query(`update public.raid_members set voted_at = now() - interval '195 seconds' where room = $1 and user_id = $2`, [rm.id, A])
    const b = await rend(B, rm.id, 'win', [0, 1])
    ok(b.win && (await rres(rm.id)).result === 'win', '4: 留下的人之後通關照常判定', b)
}
{ // 兩人隊說法衝突（一人通關、一人失敗，都在可通關之後）→ 失敗，誰都不發獎勵
    const A = await mkR('rx1'), B = await mkR('rx2'); const rm = await room([A, B]); await back('raid_rooms', rm.id, 200)
    const a = await rend(A, rm.id, 'fail', []); const b = await rend(B, rm.id, 'win', [0, 1])
    ok(a.win === false && b.win === false && (await rres(rm.id)).result === 'fail', '4: 兩人隊一勝一敗（說法衝突）：判定失敗，不發獎勵', { a, b })
}
{ // 兩人都失敗 → 失敗
    const A = await mkR('rw1'), B = await mkR('rw2'); const rm = await room([A, B]); await back('raid_rooms', rm.id, 120)
    await rend(A, rm.id, 'fail', []); const b = await rend(B, rm.id, 'fail', [])
    ok(b.win === false && (await rres(rm.id)).result === 'fail', '4: 全員失敗：判定失敗')
}
{ // 四人隊：一人回報通關不能決定；三人失敗＝失敗
    const us = [await mkR('r4a'), await mkR('r4b'), await mkR('r4c'), await mkR('r4d')]; const rm = await room(us); await back('raid_rooms', rm.id, tmin + 1)
    await rend(us[0], rm.id, 'win', [0, 1, 2, 3]); await fw(rm.id, 11)
    const a = await rend(us[0], rm.id, 'win', [0, 1, 2, 3])
    ok(a.wait && (await rres(rm.id)).result === null, '4: 四人隊一人回報通關（10 秒後）仍要等其他人', a)
    await rend(us[1], rm.id, 'fail', []); await rend(us[2], rm.id, 'fail', [])
    ok((await rres(rm.id)).result === null, '4: 四人隊一人回報通關、兩人倒下：一個人的通關不因隊友減少而成立')
    await rend(us[3], rm.id, 'fail', [])
    ok((await rres(rm.id)).result === 'fail', '4: 四人隊三人失敗：判定失敗')
}
{ // 三人隊：兩位其他隊員都沒看到第三人參與 → 掛機
    const us = [await mkR('r3a'), await mkR('r3b'), await mkR('r3c')]; const rm = await room(us); await back('raid_rooms', rm.id, 200)
    const s = (u) => rm.slot[u]
    await rend(us[0], rm.id, 'win', [s(us[0]), s(us[1])]); const b = await rend(us[1], rm.id, 'win', [s(us[0]), s(us[1])])
    const c = await rend(us[2], rm.id, 'win', [s(us[0]), s(us[1]), s(us[2])])
    ok(b.win && !b.afk && c.afk, '4: 三人隊兩位隊友都沒看到參與：判定掛機（沒有獎勵）', { b, c })
}
{ // 重送只結算一次
    const A = await mkR('rd1'), B = await mkR('rd2'); const rm = await room([A, B]); await back('raid_rooms', rm.id, 200)
    await rend(A, rm.id, 'win', [0, 1]); await rend(B, rm.id, 'win', [0, 1]); await rend(A, rm.id, 'win', [0, 1])
    const rs = []; for (let i = 0; i < 4; i++) rs.push(await rend(A, rm.id, 'win', [0, 1]))
    ok(rs.every((x) => x.dup), '4: 重送結算回 dup')
}
// ── 5. 匹配房間由伺服器開戰 ──
{
    const L = await mkR('m1'), H = await mkR('m2')
    let r = await call(L, 'raid_match', { p_boss: 'gobking' }); const mid = r.room.id
    r = await call(H, 'raid_match', { p_boss: 'gobking' }); ok(r.room && r.room.id === mid && r.room.state === 'open', '5: 配進同一個房間，人未滿先等')
    await db.query(`update public.raid_members set joined_at = now() - interval '13 seconds' where room = $1`, [mid])
    r = await call(H, 'raid_state')
    ok(r.room && r.room.state === 'run' && typeof r.room.key === 'string' && r.room.key.length === 64, '5: 達最少人數且 12 秒沒有新隊員：隊員的輪詢就開戰（隊長不用開）', r.room && r.room.state)
    const P = await mkR('p1'), Q = await mkR('p2')
    r = await call(P, 'raid_create', { p_boss: 'gobking', p_pub: false }); await call(Q, 'raid_join', { p_room: null, p_code: r.room.code }); await call(Q, 'raid_set', { p_op: 'ready' })
    await db.query(`update public.raid_members set joined_at = now() - interval '60 seconds' where room = $1`, [r.room.id])
    ok((await call(Q, 'raid_state')).room.state === 'open', '5: 一般（非匹配）房間仍由隊長開戰')
}
console.log(`${pass} 通過, ${fail} 失敗`)
process.exit(fail ? 1 : 0)
