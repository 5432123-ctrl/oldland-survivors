// 資料重置（世代 epoch）的自動測試：在 PGlite 裡跑正式的 schema.sql + loot.sql，模擬封測換版重置的完整流程。
//   node tools/test-reset.mjs
import { boot } from './pg-mock.mjs'
const { db, rpc, user } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 400)) } else console.log('✓ ' + msg) }
const call = async (uid, fn, args) => { const r = await rpc(uid, fn, args); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const one = async (q, a) => (await db.query(q, a)).rows[0]
const cnt = async (t) => +(await one(`select count(*)::int as n from ${t}`)).n
const age = (run, secs) => db.query(`update public.runs set started_at = now() - ($2 || ' seconds')::interval where id = $1`, [run, String(secs)])
const mkSave = (o = {}) => ({ gold: 100, bag: Array(48).fill(null), eq: {}, box: [], uid: 0, gift: {}, meta: {}, ...o })

// ── 重置前：三個帳號（GM、測試玩家、一般玩家），各自有角色名稱、存檔、副本紀錄 ──
const G = await user('gm@example.com'), T = await user('tester@example.com'), P = await user('player@example.com')
for (const u of [G, T, P]) await call(u, 'account_bootstrap', {})
await db.query(`update public.profiles set role = 'gm' where id = $1`, [G])
await db.query(`update public.profiles set role = 'tester' where id = $1`, [T])
await db.query(`update public.profiles set banned = true, note = '測試停權' where id = $1`, [P])
await db.query(`update public.profiles set banned = false where id = $1`, [P])
let r = await call(T, 'account_bootstrap', {}); ok(r.epoch === 1, '一開始是第 1 世代', r)
await db.query(`update public.game_config set v = '"off"' where k = 'loot_strict'`) // 重置前的舊資料（舊版沒有嚴格模式的新帳號規則）
r = await call(T, 'save_put', { p_data: mkSave(), p_rev: 0 }); ok(r.ok && r.rev === 1, '舊版用戶端（存檔沒有 ep）在第 1 世代照常存檔', r)
ok((await one(`select data from public.saves where user_id = $1`, [T])).data.ep === 1, '伺服器在存檔上蓋上世代 ep = 1')
r = await call(G, 'save_put', { p_data: mkSave({ ep: 1, gold: 5000, best: 700, wins: 9, job: { knight: { lv: 20, xp: 5 } } }), p_rev: 0 }); ok(r.ok, 'GM 存檔（有進度）', r)
r = await call(P, 'save_put', { p_data: mkSave({ ep: 1, gold: 300 }), p_rev: 0 }); ok(r.ok, '一般玩家存檔', r)
await db.query(`update public.game_config set v = '"tester"' where k = 'loot_strict'`)
for (const [u, nm] of [[G, 'GM老大'], [T, '測試阿明'], [P, '勇者小華']]) { r = await call(u, 'claim_name', { p_name: nm }); ok(r.ok, '取名 ' + nm, r) }
r = await call(T, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }); const run = r.run; await age(run, 650)
await call(T, 'run_drop', { p_run: run, p_src: 'lord' })
r = await call(T, 'run_settle', { p_run: run, p_rev: 1, p_t: 640, p_gold: 300, p_kills: 3000, p_won: true, p_hp50: true, p_king: true, p_first: true }); ok(r.ok, '測試玩家打完一場（產生 runs／run_firsts）', r)
const trev = r.rev
r = await call(T, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }); const openRun = r.run // 重置時還沒結算的場次
r = await call(T, 'submit_clear', { p_dungeon: 'goblin', p_diff: 0, p_secs: 640, p_cls: 'knight' }); ok(r.ok && r.secs >= 640 && await cnt('public.clear_records') === (r.secs ? 1 : 0), '最速通關紀錄（伺服器的秒數）', r)
await db.query(`insert into public.save_backups (user_id, data, rev, reason) select user_id, data, rev, 'daily' from public.saves`)
const before = {}; for (const t of ['public.profiles', 'public.saves', 'public.save_backups', 'public.runs', 'public.run_firsts', 'public.clear_records', 'auth.users']) before[t] = await cnt(t)
ok(before['public.saves'] === 3 && before['public.runs'] === 2 && before['public.run_firsts'] === 1 && before['public.clear_records'] === 1 && before['public.save_backups'] >= 3, '重置前的資料都在', before)
const oldG = (await one(`select data from public.saves where user_id = $1`, [G])).data

// ── 權限：玩家、GM 都不能從 API 呼叫備份／重置，也讀不到備份 ──
for (const fn of ['_season_reset', '_season_backup', '_epoch']) { r = await call(G, fn, { p_confirm: 'RESET EPOCH 1', p_note: 'x', p_lock: false }); ok(r._err, `GM 不能從遊戲呼叫 ${fn}`, r) }
let denied = false; try { await db.transaction(async (tx) => { await tx.query(`select set_config('request.jwt.sub', $1, true)`, [G]); await tx.exec('set local role authenticated'); await tx.query('select * from backup.season_snapshot') }) } catch (_) { denied = true }
ok(denied, '登入的使用者讀不到 backup.season_snapshot')

// ── 手動備份（不清除） ──
r = await one(`select public._season_backup('手動備份') as r`); const b1 = r.r
ok(b1.ep === 1 && b1.counts.saves === 3 && b1.counts.profiles === 3 && b1.counts.runs === 2, '手動備份：筆數正確', b1)
ok(await cnt('public.saves') === 3 && (await one(`select v from public.game_config where k = 'epoch'`)).v === 1, '手動備份不動任何資料')

// ── 確認字串錯誤 → 什麼都不動 ──
let err = ''; try { await db.query(`select public._season_reset('RESET EPOCH 2')`) } catch (e) { err = e.message }
ok(/確認字串不符/.test(err) && await cnt('public.saves') === 3, '確認字串不對 → 報錯、資料不動', err)
err = ''; try { await db.query(`select public._season_reset(null)`) } catch (e) { err = e.message }
ok(!!err && await cnt('public.saves') === 3, '沒有確認字串 → 報錯', err)

// ── 正式重置 ──
r = (await one(`select public._season_reset('RESET EPOCH 1') as r`)).r
ok(r.ok && r.from === 1 && r.to === 2 && r.counts.saves === 3, '重置：第 1 → 第 2 世代', r)
ok(await cnt('public.saves') === 0 && await cnt('public.save_backups') === 0 && await cnt('public.runs') === 0 && await cnt('public.run_firsts') === 0 && await cnt('public.clear_records') === 0, '存檔、存檔備份、場次、首通、最速紀錄全部清空')
ok(await cnt('auth.users') === before['auth.users'] && await cnt('public.profiles') === 3, 'Google 帳號與 profile 都還在')
const roles = Object.fromEntries((await db.query(`select id, role, name, force_used from public.profiles`)).rows.map((x) => [x.id, x]))
ok(roles[G].role === 'gm' && roles[T].role === 'tester' && roles[P].role === 'player', 'GM、測試玩家資格保留', roles)
ok(Object.values(roles).every((x) => x.name === null && x.force_used === false), '角色名稱清空（可以重新取名）')
ok(+(await one(`select count(*)::int as n from public.audit_log where action = 'season_reset'`)).n === 1, '營運紀錄有這次重置')
const snap = r.snap, bk = (await db.query(`select tbl, count(*)::int as n from backup.season_snapshot where snap = $1 group by tbl`, [snap])).rows
const bkn = Object.fromEntries(bk.map((x) => [x.tbl, x.n]))
ok(bkn.saves === 3 && bkn.profiles === 3 && bkn.runs === 2 && bkn.run_firsts === 1 && bkn.clear_records === 1 && bkn.save_backups === before['public.save_backups'], '重置當下自動備份了全部資料', bkn)
const bG = (await one(`select row from backup.season_snapshot where snap = $1 and tbl = 'saves' and row ->> 'user_id' = $2`, [snap, G])).row
ok(JSON.stringify(bG.data) === JSON.stringify(oldG) && bG.data.job.knight.lv === 20, '備份裡的存檔和原本一模一樣（JOB、金幣都在）')
const bN = (await one(`select row from backup.season_snapshot where snap = $1 and tbl = 'profiles' and row ->> 'id' = $2`, [snap, T])).row
ok(bN.name === '測試阿明' && bN.role === 'tester', '備份裡有舊的角色名稱')
err = ''; try { await db.query(`select public._season_reset('RESET EPOCH 1')`) } catch (e) { err = e.message }
ok(/RESET EPOCH 2/.test(err), '同一個確認字串不能再重置一次（世代已經是 2）', err)

// ── 重置後：舊資料不能回來 ──
r = await call(T, 'account_bootstrap', {}); ok(r.epoch === 2 && r.data === null && r.rev === 0 && r.name === null && r.role === 'tester', '重新登入：第 2 世代、沒有存檔、沒有名字、仍是測試玩家', r)
r = await call(T, 'save_put', { p_data: mkSave({ gold: 99999 }), p_rev: 0 }); ok(r.ok === false && r.epoch && r.ep === 2, '舊版用戶端（沒有 ep）→ 拒收', r)
r = await call(T, 'save_put', { p_data: mkSave({ ep: 1, gold: 99999 }), p_rev: trev }); ok(r.ok === false && r.epoch, '沒關的舊分頁（ep = 1 的存檔）→ 拒收', r)
r = await call(T, 'save_put', { p_data: mkSave({ ep: 1, gold: 99999 }), p_rev: 0, p_force: true }); ok(r.ok === false && r.epoch, '「用這台裝置的進度覆蓋雲端」帶舊存檔 → 拒收', r)
r = await call(T, 'save_put', { p_data: mkSave({ ep: '2', gold: 99999 }), p_rev: 0 }); ok(r.ok === false && r.epoch, 'ep 不是數字 → 拒收', r)
ok(await cnt('public.saves') === 0, '被拒收時沒有寫入任何存檔')
r = await call(T, 'run_settle', { p_run: openRun, p_rev: 0, p_t: 600, p_gold: 1, p_kills: 1, p_won: false, p_hp50: false, p_king: false, p_first: false }); ok(r.ok === false, '重置前的場次不能結算', r)
r = await call(T, 'run_claim', { p_rev: 0 }); ok(r.ok === false || r.n === 0, '重置前的戰利品不能補領', r)
r = await call(T, 'save_put', { p_data: mkSave({ ep: 2, gold: 50000, job: { knight: { lv: 50 } } }), p_rev: 0 }); ok(r.ok && r.rev === 1 && r.fresh && r.data.gold === 0 && !r.data.job, '新版用戶端（ep = 2）建立新角色：本機帶來的金幣、JOB 都不收', r)
ok((await one(`select data from public.saves where user_id = $1`, [T])).data.ep === 2, '新存檔蓋上 ep = 2')
r = await call(T, 'claim_name', { p_name: '測試阿明' }); ok(r.ok, '可以用回原本的名字', r)
r = await call(P, 'claim_name', { p_name: 'GM老大' }); ok(r.ok === false || r.reason, '名稱規則照舊（GM 開頭的名字還是不行）', r)
r = await call(T, 'save_put', { p_data: mkSave({ ep: 2, gold: 0, job: { knight: { lv: 3 } } }), p_rev: 1 }); ok(r.ok && r.fixed && r.data.job.knight.lv === 1, '新角色正常存檔（自己改的 JOB 等級被換回 1）', r)
r = await call(T, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }); ok(r.ok, '新角色可以開場', r)

// ── 只還原一位玩家（客服用，reset-season.sql 裡的語法）──
await db.query(`insert into public.saves (user_id, data, rev)
    select (row ->> 'user_id')::uuid, (row -> 'data') || jsonb_build_object('ep', public._epoch(false)), 1
    from backup.season_snapshot where snap = $1 and tbl = 'saves' and row ->> 'user_id' = $2
    on conflict (user_id) do update set data = excluded.data, rev = public.saves.rev + 1, updated_at = now()`, [snap, G])
r = await call(G, 'account_bootstrap', {}); ok(r.data && r.data.gold === 5000 && r.data.ep === 2 && r.data.job.knight.lv === 20, '還原語法：GM 的舊存檔回來了，而且是新世代', r.data && { gold: r.data.gold, ep: r.data.ep })
r = await call(G, 'save_put', { p_data: { ...r.data, gold: 4000 }, p_rev: r.rev }); ok(r.ok, '還原後可以正常存檔', r)

// ── schema.sql 可以重複執行，不會動到世代與備份 ──
const fs = await import('node:fs')
await db.exec(fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8'))
ok((await one(`select v from public.game_config where k = 'epoch'`)).v === 2 && +(await one(`select count(*)::int as n from backup.season_snapshot where snap = $1`, [snap])).n > 0, '重跑 schema.sql：世代仍是 2、備份還在')

console.log(`\n${n - fails}／${n} 通過`)
process.exit(fails ? 1 : 0)
