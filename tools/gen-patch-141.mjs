// v1.4.1 資料庫更新檔（世界廣播・JOB 勇者榜・觀戰金鑰・舊版最速通關榜退場）：
//   node tools/gen-patch-141.mjs [線上目前的版本 commit=HEAD]  →  supabase/patch-v1.4.1.sql、supabase/patch-v1.4.1-rollback.sql
// 在 PGlite 演練：
//   1. 線上版本＋更新檔（執行兩次）＝ 整份新版 schema.sql：函式、權限、資料表、設定完全相同（觀戰金鑰 cfg:spec 是隨機的，只檢查存在）
//   2. 線上版本＋更新檔＋還原檔（執行兩次）＝ 線上版本
//   3. 每一步既有存檔、帳號、重啟紀錄、首通與通關紀錄、信件一個位元組都不變；更新後立刻能打一場、強化、讀勇者榜
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const root = new URL('..', import.meta.url), ref = process.argv[2] || 'HEAD'
const read = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
const show = (f) => execSync(`git show ${ref}:${f}`, { encoding: 'utf8', cwd: root, maxBuffer: 1 << 26 }).replace(/\r\n/g, '\n')
const S = read('supabase/schema.sql'), L = read('supabase/loot.sql'), O = show('supabase/schema.sql'), OL = show('supabase/loot.sql')
const fns = (src) => { const m = new Map(), re = /^create or replace function public\.(\w+)\(/gm; let x
    while ((x = re.exec(src))) { const e = src.indexOf('$$;', src.indexOf('$$', x.index) + 2); if (e < 0) throw new Error('找不到結尾 ' + x[1]); m.set(x[1], { name: x[1], text: src.slice(x.index, e + 3) + '\n' }) }
    return m }
const oldF = fns(O), newF = fns(S)
const changed = [...newF.values()].filter((v) => oldF.has(v.name) && oldF.get(v.name).text !== v.text)
const added = [...newF.values()].filter((v) => !oldF.has(v.name)).map((v) => v.name)
const removed = [...oldF.keys()].filter((k) => !newF.has(k))
const want = ['enhance_item', 'run_start', '_run_drop', '_run_finish']
if (changed.map((x) => x.name).sort().join() !== [...want].sort().join()) throw new Error('變更的函式和預期不同：' + changed.map((x) => x.name).join('、'))
if (removed.join() !== 'dungeon_records') throw new Error('刪除的函式和預期不同：' + removed.join('、'))
// 新的段落（資料表、函式、設定、權限）：schema.sql 最後的「社群」段落，原樣放進更新檔
const mark = '-- ───────────────────────── 社群：世界廣播・JOB 勇者榜・觀戰金鑰（v1.4.1）'
const sec = S.slice(S.indexOf(mark)); if (S.indexOf(mark) < 0) throw new Error('找不到 v1.4.1 段落')
const patch = `-- OLDLAND Survivors 資料庫更新 v1.4.1：世界廣播、JOB 勇者榜、觀戰金鑰；舊版最速通關榜退場。由 tools/gen-patch-141.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。不會改動任何存檔、帳號、資產或掉落設定：
--   新增資料表 world_bc（世界廣播，保留 3 天）、job_rank／job_rank_meta（勇者榜每小時的共用快照）；game_config 'spec'（觀戰金鑰，已存在就不動）。
--   新增函式：${added.join('、')}
--   變更的函式：${changed.map((x) => x.name).join('、')}（掉落／強化結果完全不變，只多寫一筆廣播、多回傳廣播編號；run_start 多回傳這一場的觀戰密鑰）
--   刪除：dungeon_records()（舊版最速通關榜的公開查詢）。clear_records 資料表與 submit_clear 保留（資產監控仍在用）。
-- 回退：執行 supabase/patch-v1.4.1-rollback.sql。
begin;
${sec.trimEnd()}

${changed.map((x) => x.text).join('\n')}
commit;
`
// 還原檔：舊版函式換回來、最速通關榜查詢補回來、新的函式／資料表／設定刪掉（廣播與勇者榜快照都是可重算的衍生資料）
const oldRecs = O.match(/^-- 每個副本・難度的第一名[\s\S]*?^grant execute on function public\.dungeon_records\(\) to anon, authenticated;$/m)
if (!oldRecs) throw new Error('舊版 schema 找不到 dungeon_records')
const recsFn = oldRecs[0].match(/^create or replace function public\.dungeon_records\(\)[\s\S]*?^\$\$;$/m)[0]
const sigs = { _bc_add: '(uuid, text, text, jsonb)', bc_list: '(bigint)', _job_rank_build: '()', _job_rank_refresh: '()', job_rank_get: '()', _spec_rs: '(uuid)', spec_join: '(uuid)' }
for (const a of added) if (!sigs[a]) throw new Error('還原檔不知道 ' + a + ' 的參數')
const rollback = `-- OLDLAND Survivors 資料庫還原 v1.4.1 → v1.4.0。由 tools/gen-patch-141.mjs 產生，請勿手動修改。可重複執行。
-- 存檔、帳號、資產一律不動；只把 v1.4.1 的函式換回 v1.4.0、補回最速通關榜查詢，並刪除世界廣播與勇者榜快照（都是衍生資料）及觀戰金鑰。
begin;
${changed.map((x) => oldF.get(x.name).text).join('\n')}
${recsFn}
revoke execute on function public.dungeon_records() from public, anon;
grant execute on function public.dungeon_records() to anon, authenticated;
${added.map((a) => `drop function if exists public.${a}${sigs[a]};`).join('\n')}
drop table if exists public.world_bc;
drop table if exists public.job_rank;
drop table if exists public.job_rank_meta;
delete from public.game_config where k = 'spec';
commit;
`
// Supabase 的 API 角色開著 pg_safeupdate：沒有 where 的 delete／update 會失敗（PGlite 沒有這個限制，所以這裡另外檢查）
const unsafe = patch.split('\n').filter((l) => /^\s*(delete from|update) public\.\w+(\s+set\s[^;]*)?;/i.test(l) && !/\bwhere\b/i.test(l))
if (unsafe.length) throw new Error('沒有 where 的 delete／update（正式資料庫會拒絕）：\n' + unsafe.join('\n'))
fs.writeFileSync(new URL('supabase/patch-v1.4.1.sql', root), patch)
fs.writeFileSync(new URL('supabase/patch-v1.4.1-rollback.sql', root), rollback)

// ── 演練
const CR = String.fromCharCode(13)
const sig = async (db) => new Map([...(await db.query(`select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' k, pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '') v from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f' order by 1`)).rows,
    ...(await db.query(`select 'cfg:' || k k, case when k = 'spec' then 'random' else v::text end v from public.game_config order by k`)).rows,
    ...(await db.query(`select 'col:' || table_name || '.' || column_name k, data_type || coalesce(column_default, '') v from information_schema.columns where table_schema = 'public' order by 1`)).rows,
    ...(await db.query(`select 'idx:' || indexname k, indexdef v from pg_indexes where schemaname = 'public' order by 1`)).rows,
    ...(await db.query(`select 'tbl:' || c.relname k, c.relrowsecurity::text || coalesce(c.relacl::text, '') v from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' order by 1`)).rows].map((x) => [x.k, String(x.v).split(CR).join('').replace(/\{([^{}]*=[^{}]*)\}$/, (m, g) => '{' + g.split(',').sort().join(',') + '}')])) // 權限清單只比內容，不比順序
const diff = (a, b) => [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k))
const seed = async (A) => {
    const u = await A.user('p@example.com'), gm = await A.user('gm@example.com')
    await A.rpc(gm, 'account_bootstrap', {}); await A.db.query(`update public.profiles set role = 'gm' where id = $1`, [gm])
    await A.rpc(u, 'account_bootstrap', {}); await A.rpc(u, 'set_name', { p_name: '測試勇者' }).catch(() => { })
    await A.rpc(u, 'save_put', { p_data: { gold: 77, bag: Array(48).fill(null), eq: {}, job: { knight: { lv: 12, xp: 300, xv: 2, n: {} } } }, p_rev: 0 })
    await A.rpc(gm, 'gm_restart_set', { p_ch: 'beta', p_minutes: 30, p_reason: '舊排程', p_msg: '', p_min_v: 0, p_lock: 5 })
    await A.db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, 'goblin', 0) on conflict do nothing`, [u])
    await A.db.query(`insert into public.clear_records (user_id, dungeon, diff, secs, cls) values ($1, 'goblin', 0, 600, 'knight') on conflict do nothing`, [u]).catch(() => { })
    return { u, gm }
}
const snap = async (A) => JSON.stringify([(await A.db.query('select user_id, data, rev, updated_at from public.saves order by user_id')).rows,
    (await A.db.query('select id, role, banned, name from public.profiles order by id')).rows, (await A.db.query('select * from public.restarts order by id')).rows,
    (await A.db.query('select * from public.run_firsts order by 1, 2, 3')).rows, (await A.db.query('select * from public.clear_records order by 1, 2, 3')).rows,
    (await A.db.query('select count(*) from public.mails')).rows])
const A = await boot({ sql: [O, OL] }), { u } = await seed(A)
const s0 = await snap(A), sigOld = await sig(A.db)
const recsBefore = (await A.rpc(u, 'dungeon_records', {})).body
await A.db.exec(patch); await A.db.exec(patch); await A.refresh()
const keyA = (await A.db.query(`select v->>'key' k from public.game_config where k = 'spec'`)).rows[0]?.k
await A.db.exec(patch); await A.refresh()
const keyB = (await A.db.query(`select v->>'key' k from public.game_config where k = 'spec'`)).rows[0]?.k
const B = await boot({ sql: [S, L] })
const d1 = diff(await sig(A.db), await sig(B.db)), k1 = (await snap(A)) === s0
// 更新後立刻可用：勇者榜、開一場（拿到觀戰密鑰）
const rk = (await A.rpc(u, 'job_rank_get', {})).body
const rs = (await A.rpc(u, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' })).body
const live = rk && rk.top && rk.top.knight && rk.top.knight.length === 1 && rs && rs.ok && typeof rs.sk === 'string' && rs.sk.length === 64
// 還原演練
const D = await boot({ sql: [O, OL] }); await seed(D)
await D.db.exec(patch); await D.db.exec(rollback); await D.db.exec(rollback); await D.refresh()
const d3 = diff(await sig(D.db), sigOld)
const E = await boot({ sql: [O, OL] }), { u: ue } = await seed(E); const sE = await snap(E)
await E.db.exec(patch); await E.db.exec(rollback); await E.refresh()
const k3 = (await snap(E)) === sE, recsAfter = (await E.rpc(ue, 'dungeon_records', {})).body
console.log(`patch-v1.4.1.sql ${(patch.length / 1024).toFixed(1)} KB、rollback ${(rollback.length / 1024).toFixed(1)} KB；新增 ${added.join('、')}；變更 ${changed.map((x) => x.name).join('、')}；刪除 ${removed.join('、')}`)
console.log(`1. ${ref}＋更新檔（三次） vs 新版 schema：${d1.length ? '不同 ✗ ' + d1.join('、') : '完全相同 ✓'}；資料${k1 ? '沒變 ✓' : '被改動 ✗'}；觀戰金鑰重跑不變 ${keyA && keyA === keyB ? '✓' : '✗'}`)
console.log(`   更新後勇者榜與開場：${live ? '正常 ✓' : '異常 ✗ ' + JSON.stringify({ rk, rs })}`)
console.log(`2. ${ref}＋更新檔＋還原檔（兩次） vs ${ref}：${d3.length ? '不同 ✗ ' + d3.join('、') : '完全相同 ✓'}；資料${k3 ? '沒變 ✓' : '被改動 ✗'}；最速通關榜查詢還原 ${JSON.stringify(recsAfter) === JSON.stringify(recsBefore) ? '✓' : '✗'}`)
process.exit(!d1.length && !d3.length && k1 && k3 && live && keyA === keyB && JSON.stringify(recsAfter) === JSON.stringify(recsBefore) ? 0 : 1)
