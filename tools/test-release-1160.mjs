// v1.16.0「失落的王城」發布演練（PGlite）：發布前線上狀態（fb817a9 的 schema＋正式 loot v1.15.2＋Beta v=194 的 loot_beta）
//   ＋ release-1160.sql（兩次）＝新版設定（loot.sql，沒有 loot_beta）；測試期間的王城裝備被清除並備份、其他資產不動；
//   正式站舊紫魂轉成新魂魄、Beta 站不動；一般玩家可以出征王城；發布後拿到的王城裝備重跑發布檔也不會被清；
//   release-1160-rollback.sql（兩次）回到發布前的設定與魂魄。
//   node tools/test-release-1160.mjs [發布前的 commit]
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const ref = process.argv[2] || 'fb817a9'
const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8')
const show = (p) => execSync(`git show ${ref}:${p}`, { encoding: 'utf8', maxBuffer: 1 << 26 })
const rel = read('supabase/release-1160.sql'), rb = read('supabase/release-1160-rollback.sql')
const lit = (s) => JSON.parse(s.match(/values \('loot(?:_beta)?', '([\s\S]*?)'::jsonb\)/)[1].replace(/''/g, "'"))
const NEW = lit(read('supabase/loot.sql')), OLD = lit(show('supabase/loot.sql')), OLDB = lit(show('supabase/loot-beta.sql'))
const C = (o) => JSON.stringify(o, (k, v) => v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((x) => [x, v[x]])) : v) // jsonb 的鍵順序和 JSON 不同：排序後比較
let fails = 0, n = 0
const ok = (c, m, x) => { n++; if (!c) fails++; console.log((c ? '✓ ' : '✗ ') + m + (c || x === undefined ? '' : ' ' + JSON.stringify(x).slice(0, 500))) }
const A = await boot({ sql: [show('supabase/schema.sql'), show('supabase/loot.sql'), show('supabase/loot-beta.sql')] })
const { db, rpc, user } = A
const q = async (s, a = []) => (await db.query(s, a)).rows
const cfg = async (k) => { const r = await q(`select v from public.game_config where k = $1`, [k]); return r.length ? r[0].v : null }
const call = async (uid, fn, args, ch) => { const r = await rpc(uid, fn, args, ch); return r.status !== 200 ? { _err: r.status, ...r.body } : r.body }
ok(read('supabase/schema.sql').replace(/\r/g, '') === show('supabase/schema.sql').replace(/\r/g, ''), 'schema.sql 和發布前相同（這次不改函式與資料表）')
ok(C(await cfg('loot')) === C(OLD) && (await cfg('loot_beta')), '發布前：正式設定是 v1.15.2，loot_beta 存在')

const mkSave = (o = {}) => ({ ep: 1, gold: 100, cls: 'knight', bag: Array(48).fill(null), eq: {}, box: [], wh: [], uid: 50, gift: {}, meta: {}, name: '勇者', ...o })
const P = await user('rel-p@example.com'), T = await user('rel-t@example.com'), Q = await user('rel-q@example.com')
for (const u of [P, T, Q]) { await call(u, 'account_bootstrap', {}); await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 }) }
await db.query(`update public.profiles set role = 'tester' where id = $1`, [T])
const it = (k, u, e = 0) => ({ k, u, e, q: 1 })
// T（測試玩家）：Beta 期間拿到的王城裝備（背包、裝備欄、暫存箱）＋一般裝備；P（一般玩家）：只有一般裝備
const tBag = Array(48).fill(null); tBag[0] = it('k_head1', 1); tBag[1] = it('g_head1', 2); tBag[2] = it('k_sword2', 3, 4)
await db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [T, JSON.stringify(mkSave({ bag: tBag, eq: { weapon: it('k_sword3', 4) }, box: [it('k_ring3', 5), it('g_ring1', 6)] }))])
const pBag = Array(48).fill(null); pBag[0] = it('g_head1', 1)
await db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [P, JSON.stringify(mkSave({ bag: pBag }))])
const tRev0 = (await q(`select rev from public.saves where user_id = $1`, [T]))[0].rev, pSave0 = (await q(`select data::text d, rev from public.saves where user_id = $1`, [P]))[0]
// 魂魄：P 在正式站只收服哥布林王＋魂魄庫有墓穴守衛長；Q 新舊都收服；T 在 Beta 站已經轉換過（不應該再動）
const t0 = '2026-12-10T01:02:03Z'
await db.query(`insert into public.tf_unlocks (user_id, form, env, at) values ($1, 'gking', 'prod', $3), ($2, 'gking', 'prod', $3), ($2, 'gmage', 'prod', $3), ($4, 'gmage', 'beta', $3)`, [P, Q, t0, T])
await db.query(`insert into public.soul_bank (user_id, form, env, n) values ($1, 'warden', 'prod', 2), ($2, 'gmage', 'beta', 3)`, [P, T])
const beta0 = JSON.stringify(await q(`select user_id, form, env, n from public.soul_bank where env = 'beta' order by 1, 2`))

await db.exec(rel); await db.exec(rel)
ok(C(await cfg('loot')) === C(NEW), '發布後：正式設定＝新版 loot.sql（王城、31 件裝備、新魂魄、退役對照）')
ok((await cfg('loot_beta')) === null, '發布後：loot_beta 已刪除（測試玩家改用正式設定）')
const L = await cfg('loot')
ok(L.dg.castle && !L.tf.forms.gking && !L.tf.forms.warden && L.tf.forms.kexec && L.tf.forms.fking && L.items.k_ks4.sell > 0, '正式設定：王城開放、舊紫魂不在招魂池、新魂魄與紅色專武在、王城裝備可以賣')
const tS = (await q(`select data, rev from public.saves where user_id = $1`, [T]))[0], ks = (d) => JSON.stringify(d).match(/"k":"k_[a-z0-9]+"/g) || []
ok(ks(tS.data).length === 0 && tS.data.bag[1].k === 'g_head1' && tS.data.box.length === 1 && tS.data.box[0].k === 'g_ring1' && !tS.data.eq.weapon && tS.rev === tRev0 + 1, '測試期間的王城裝備全部清除（背包、裝備欄、暫存箱），一般裝備不動，rev +1', tS.data)
const bak = await q(`select loc, count(*)::int n from public.bak_v1160_testgear group by loc`)
ok(bak.length === 1 && bak[0].n === 4, '清除的 4 件備份在 bak_v1160_testgear', bak)
const pS = (await q(`select data::text d, rev from public.saves where user_id = $1`, [P]))[0]
ok(pS.d === pSave0.d && pS.rev === pSave0.rev, '一般玩家的存檔完全沒動')
const un = async (u, env) => (await q(`select form from public.tf_unlocks where user_id = $1 and env = $2 order by form`, [u, env])).map((x) => x.form).join()
const bk = async (u, env) => Object.fromEntries((await q(`select form, n from public.soul_bank where user_id = $1 and env = $2 and n > 0`, [u, env])).map((x) => [x.form, x.n]))
ok((await un(P, 'prod')) === 'gmage' && JSON.stringify(await bk(P, 'prod')) === '{"knell":2}', 'P：哥布林王 → 哥布林法師、魂魄庫的墓穴守衛長 → 喪鐘守墓人', [await un(P, 'prod'), await bk(P, 'prod')])
ok((await un(Q, 'prod')) === 'gmage' && JSON.stringify(await bk(Q, 'prod')) === '{"gmage":1}', 'Q：新舊都有 → 舊的變成哥布林法師的重複魂魄 +1', [await un(Q, 'prod'), await bk(Q, 'prod')])
ok(JSON.stringify(await q(`select user_id, form, env, n from public.soul_bank where env = 'beta' order by 1, 2`)) === beta0, 'Beta 站的魂魄不動')
const sr = await q(`select count(*)::int c from public.soul_retire_log`)
ok(sr[0].c === 3, '轉換紀錄 3 筆（重跑發布檔不重複）', sr)
const obs = await cfg('obs_rel')
ok(obs['1.16.0'] && obs['1.16.0'].cv === 195 && obs['1.16.0'].sql_at, 'obs_rel 記錄 v1.16.0（cv 195）', obs['1.16.0'])
// 一般玩家可以出征王城（伺服器開場；有前一章的通關紀錄）
await db.query(`insert into public.run_firsts (user_id, dungeon, diff, at) values ($1, 'goblin', 0, now()), ($1, 'crypt', 0, now()) on conflict do nothing`, [P])
let r = await call(P, 'run_start', { p_dungeon: 'castle', p_diff: 0, p_cls: 'knight' }, 'prod.195.1')
ok(r.ok, '一般玩家（正式站）可以開始王城普通', r)
// 發布後合法取得的王城裝備：重跑發布檔不清
const pb2 = Array(48).fill(null); pb2[0] = it('g_head1', 1); pb2[5] = it('k_pal4', 9)
await db.query(`update public.saves set data = jsonb_set(data, '{bag}', $2::jsonb), rev = rev + 1 where user_id = $1`, [P, JSON.stringify(pb2)])
await db.exec(rel)
ok((await q(`select data from public.saves where user_id = $1`, [P]))[0].data.bag[5].k === 'k_pal4', '發布後拿到的王城裝備：重跑發布檔不會被清（loot 已有 dg.castle）')

// 回復
await db.query(`update public.runs set settled_at = now() where settled_at is null`)
await db.exec(rb); await db.exec(rb)
ok(C(await cfg('loot')) === C(OLD) && C(await cfg('loot_beta')) === C(OLDB), '回復後：loot 回到 v1.15.2、loot_beta 回到 Beta v=194')
ok((await un(P, 'prod')) === 'gking' && JSON.stringify(await bk(P, 'prod')) === '{"warden":2}' && (await un(Q, 'prod')) === 'gking,gmage' && JSON.stringify(await bk(Q, 'prod')) === '{}', '回復後：正式站的舊紫魂回來（P、Q 都和發布前相同）', [await un(P, 'prod'), await bk(P, 'prod'), await un(Q, 'prod'), await bk(Q, 'prod')])
ok(!(await cfg('obs_rel'))['1.16.0'], '回復後：obs_rel 沒有 1.16.0')
await db.exec(rel)
ok(C(await cfg('loot')) === C(NEW) && (await un(P, 'prod')) === 'gmage', '回復後再發布一次：回到新版')
console.log(`\n${n - fails}/${n} 通過`)
process.exit(fails ? 1 : 0)
