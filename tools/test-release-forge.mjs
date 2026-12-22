// v1.21.0「凜冬熔爐・首領覺醒」發布演練（PGlite）：發布前線上狀態（9880c78 的 schema＋正式 loot v1.20.3＋Beta ?v=306 的 loot_beta＋revive on.prod off）
//   ＋ release-forge.sql（兩次）＝新版設定（loot.sql，沒有 loot_beta）、死亡復活開放正式站；測試期間的凜冬熔爐裝備被清除並備份、其他資產不動；
//   一般玩家可以出征凜冬熔爐、用真的鑽石復活；發布後拿到的凜冬熔爐裝備重跑發布檔也不會被清；
//   release-forge-rollback.sql（兩次）回到發布前的設定。
//   node tools/test-release-forge.mjs [發布前的 commit]
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const ref = process.argv[2] || '9880c78'
const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8')
const show = (p) => execSync(`git show ${ref}:${p}`, { encoding: 'utf8', maxBuffer: 1 << 26 })
const rel = read('supabase/release-forge.sql'), rb = read('supabase/release-forge-rollback.sql')
const lit = (s) => JSON.parse(s.match(/values \('loot(?:_beta)?', '([\s\S]*?)'::jsonb\)/)[1].replace(/''/g, "'"))
const NEW = lit(read('supabase/loot.sql')), OLD = lit(show('supabase/loot.sql')), OLDB = lit(show('supabase/loot-beta.sql'))
const C = (o) => JSON.stringify(o, (k, v) => v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((x) => [x, v[x]])) : v)
let fails = 0, n = 0
const ok = (c, m, x) => { n++; if (!c) fails++; console.log((c ? '✓ ' : '✗ ') + m + (c || x === undefined ? '' : ' ' + JSON.stringify(x).slice(0, 500))) }
const A = await boot({ sql: [show('supabase/schema.sql'), show('supabase/loot.sql'), show('supabase/loot-beta.sql')] })
const { db, rpc, user } = A
const q = async (s, a = []) => (await db.query(s, a)).rows
const cfg = async (k) => { const r = await q(`select v from public.game_config where k = $1`, [k]); return r.length ? r[0].v : null }
const call = async (uid, fn, args, ch) => { const r = await rpc(uid, fn, args, ch); return r.status !== 200 ? { _err: r.status, ...r.body } : r.body }
const PROD = 'prod.307.1'
ok(read('supabase/schema.sql').replace(/\r/g, '') === show('supabase/schema.sql').replace(/\r/g, ''), 'schema.sql 和發布前相同（這次不改函式與資料表）')
ok(C(await cfg('loot')) === C(OLD) && (await cfg('loot_beta')) && (await cfg('revive')).on.prod === 'off', '發布前：正式設定是 v1.20.3、loot_beta 存在、復活正式站關閉')

const mkSave = (o = {}) => ({ ep: 1, gold: 100, dia: 100, cls: 'knight', bag: Array(48).fill(null), eq: {}, box: [], wh: [], uid: 50, gift: {}, meta: {}, name: '勇者', ...o })
const P = await user('relf-p@example.com'), T = await user('relf-t@example.com')
for (const u of [P, T]) { await call(u, 'account_bootstrap', {}); await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 }) }
await db.query(`update public.profiles set role = 'tester' where id = $1`, [T])
const it = (k, u, e = 0) => ({ k, u, e, q: 1 })
const tBag = Array(48).fill(null); tBag[0] = it('f_head1', 1); tBag[1] = it('k_head1', 2); tBag[2] = it('f_sword2', 3, 4)
await db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [T, JSON.stringify(mkSave({ bag: tBag, eq: { weapon: it('f_pal4', 4) }, box: [it('f_ring3', 5), it('g_ring1', 6)] }))])
const pBag = Array(48).fill(null); pBag[0] = it('k_head1', 1)
await db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [P, JSON.stringify(mkSave({ bag: pBag }))])
const tRev0 = (await q(`select rev from public.saves where user_id = $1`, [T]))[0].rev, pSave0 = (await q(`select data::text d, rev from public.saves where user_id = $1`, [P]))[0]
const rv0 = await cfg('revive')

await db.exec(rel); await db.exec(rel)
ok(C(await cfg('loot')) === C(NEW), '發布後：正式設定＝新版 loot.sql（凜冬熔爐、31 件裝備、7 種新魂魄、王城新金幣）')
ok((await cfg('loot_beta')) === null, '發布後：loot_beta 已刪除（測試玩家改用正式設定）')
const L = await cfg('loot')
ok(L.dg.forge && L.tf.forms.fgiant && L.items.f_pal4.sell > 0 && C(L.dg.castle.coin) === '[13,26,54]' && C(L.dg.castle.clear) === '[250,800,1600]' && C(L.dg.forge.clear) === '[300,1000,2000]', '正式設定：凜冬熔爐開放、新魂魄在、凜冬熔爐裝備可以賣、第三四章金幣是新的')
const R1 = await cfg('revive')
ok(R1.on.prod === 'all' && R1.on.beta === rv0.on.beta && C(R1.cost) === '[20,50]' && R1.max === 2, '死亡復活：正式站 all、Beta 不變、20／50、最多 2 次', R1)
const tS = (await q(`select data, rev from public.saves where user_id = $1`, [T]))[0], fs_ = (d) => JSON.stringify(d).match(/"k":"f_[a-z0-9]+"/g) || []
ok(fs_(tS.data).length === 0 && tS.data.bag[1].k === 'k_head1' && tS.data.box.length === 1 && tS.data.box[0].k === 'g_ring1' && !tS.data.eq.weapon && tS.rev === tRev0 + 1, '測試期間的凜冬熔爐裝備全部清除（背包、裝備欄、暫存箱），其他裝備不動，rev +1', tS.data)
const bak = await q(`select loc, count(*)::int n from public.bak_v1210_testgear group by loc`)
ok(bak.length === 1 && bak[0].n === 4, '清除的 4 件備份在 bak_v1210_testgear', bak)
const pS = (await q(`select data::text d, rev from public.saves where user_id = $1`, [P]))[0]
ok(pS.d === pSave0.d && pS.rev === pSave0.rev, '一般玩家的存檔完全沒動')
const obs = await cfg('obs_rel')
ok(obs['1.21.0f'] && obs['1.21.0f'].cv === 307 && obs['1.21.0f'].sql_at, 'obs_rel 記錄 1.21.0f（cv 307）', obs)
// 一般玩家（正式站）：通關王城後可以出征凜冬熔爐，倒下可以用真的鑽石復活
await db.query(`insert into public.run_firsts (user_id, dungeon, diff, at) values ($1, 'goblin', 0, now()), ($1, 'crypt', 0, now()), ($1, 'castle', 0, now()) on conflict do nothing`, [P])
let r = await call(P, 'run_start', { p_dungeon: 'forge', p_diff: 0, p_cls: 'knight' }, PROD)
ok(r.ok, '一般玩家（正式站）可以開始凜冬熔爐普通', r)
const i = await call(P, 'revive_info', {}, PROD)
ok(i.ok && i.on && i.cur === 'dia', 'revive_info（正式站）：開放、用鑽石', i)
const s0 = (await q(`select rev from public.saves where user_id = $1`, [P]))[0].rev
const rr = await call(P, 'run_revive', { p_run: r.run, p_n: 1, p_rev: s0 }, PROD)
ok(rr.ok && rr.cost === 20 && rr.cur === 'dia' && rr.bal === 80, '正式站復活：扣 20 鑽石（100 → 80）', rr)
// 發布後合法取得的凜冬熔爐裝備：重跑發布檔不清
const pb2 = Array(48).fill(null); pb2[0] = it('k_head1', 1); pb2[5] = it('f_pal4', 9)
await db.query(`update public.saves set data = jsonb_set(data, '{bag}', $2::jsonb), rev = rev + 1 where user_id = $1`, [P, JSON.stringify(pb2)])
await db.exec(rel)
ok((await q(`select data from public.saves where user_id = $1`, [P]))[0].data.bag[5].k === 'f_pal4', '發布後拿到的凜冬熔爐裝備：重跑發布檔不會被清（loot 已有 dg.forge）')

// 回復
await db.query(`update public.runs set settled_at = now() where settled_at is null`)
await db.exec(rb); await db.exec(rb)
ok(C(await cfg('loot')) === C(OLD) && C(await cfg('loot_beta')) === C(OLDB) && (await cfg('revive')).on.prod === 'off', '回復後：loot 回到 v1.20.3、loot_beta 回到 Beta ?v=306、復活正式站關閉')
ok(!(await cfg('obs_rel'))['1.21.0f'], '回復後：obs_rel 沒有 1.21.0f')
await db.exec(rel)
ok(C(await cfg('loot')) === C(NEW) && (await cfg('revive')).on.prod === 'all', '回復後再發布一次：回到新版')
console.log(`\n${n - fails}/${n} 通過`)
process.exit(fails ? 1 : 0)
