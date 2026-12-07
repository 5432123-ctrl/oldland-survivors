// v1.2.1 資料庫更新檔：全服重啟的「停止副本入場」改成 GM 每次排定時自己設定（restarts.lock_s；gm_restart_set 多一個 p_lock）。
//   node tools/gen-patch-121.mjs [線上目前的版本 commit=0dbd000]  →  supabase/patch-121.sql
// 在 PGlite 演練：「線上版本＋更新檔（執行兩次）」和「整份新版 schema.sql」的函式、權限、資料表、設定完全相同；既有存檔、帳號、設定、重啟紀錄一個位元組都不變；
//   舊的 GM 介面（5 個參數）照樣排得到重啟（停止入場預設 5 分鐘）。
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const root = new URL('..', import.meta.url), ref = process.argv[2] || '0dbd000'
const read = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
const show = (f) => execSync(`git show ${ref}:${f}`, { encoding: 'utf8', cwd: root, maxBuffer: 1 << 26 }).replace(/\r\n/g, '\n')
const S = read('supabase/schema.sql'), O = show('supabase/schema.sql'), L = read('supabase/loot.sql')
const fns = (src) => { const m = new Map(), re = /^create or replace function public\.(\w+)\(/gm; let x
    while ((x = re.exec(src))) { const e = src.indexOf('$$;', src.indexOf('$$', x.index) + 2); if (e < 0) throw new Error('找不到結尾 ' + x[1]); m.set(x[1] + src.slice(x.index, src.indexOf(')', x.index)), { name: x[1], text: src.slice(x.index, e + 3) + '\n' }) }
    return m }
const byName = (m) => new Map([...m.values()].map((v) => [v.name, v])), oldF = byName(fns(O)), newF = byName(fns(S)), changed = [...newF].filter(([k, v]) => !oldF.has(k) || oldF.get(k).text !== v.text).map(([, v]) => v)
const want = ['_rs_lock', 'restart_state', 'gm_restart_set', 'gm_restart_list']
if (changed.map((x) => x.name).sort().join() !== [...want].sort().join()) throw new Error('變更的函式和預期不同：' + changed.map((x) => x.name).join('、'))
const line = (re) => { const m = S.match(re); if (!m) throw new Error('找不到 ' + re); return m[0] }
const patch = `-- OLDLAND Survivors 資料庫更新 v1.2.1：全服重啟的「停止副本入場」改由 GM 每次排定時設定。由 tools/gen-patch-121.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。不會改動任何存檔、帳號、資產或設定：
--   restarts 多一個欄位 lock_s（重啟前幾秒停止入場；舊紀錄是 null，照舊用 game_config 'restart' 的 lock 720）。
--   gm_restart_set 多一個參數 p_lock（分鐘，0～倒數；沒給 = 5，舊版 GM 介面照樣可用）；restart_state／gm_restart_list 回傳每次重啟的停止入場秒數。
--   變更的函式：${changed.map((x) => x.name).join('、')}
begin;
${line(/^alter table public\.restarts add column if not exists lock_s integer;.*$/m)}
${line(/^drop function if exists public\.gm_restart_set\(text, integer, text, text, integer\);.*$/m)}
${changed.map((x) => x.text).join('\n')}
${line(/^revoke execute on function public\._client\(\)[\s\S]*?;$/m)}
${line(/^grant execute on function public\.restart_state\(text\) to anon, authenticated;$/m)}
${line(/^grant execute on function public\.gm_restart_set\(text, integer, text, text, integer, integer\)[^;]*;$/m)}
commit;
`
fs.writeFileSync(new URL('supabase/patch-121.sql', root), patch)
const sig = async (db) => [...(await db.query(`select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' k, pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '') v from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f' order by 1`)).rows,
    ...(await db.query(`select 'cfg:' || k k, v::text v from public.game_config order by k`)).rows,
    ...(await db.query(`select 'col:' || table_name || '.' || column_name k, data_type || coalesce(column_default, '') v from information_schema.columns where table_schema = 'public' order by 1`)).rows,
    ...(await db.query(`select 'tbl:' || c.relname k, c.relrowsecurity::text || coalesce(c.relacl::text, '') v from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' order by 1`)).rows]
const A = await boot({ sql: [O, L] })
const u = await A.user('p@example.com'), gm = await A.user('gm@example.com')
await A.rpc(gm, 'account_bootstrap', {}); await A.db.query(`update public.profiles set role = 'gm' where id = $1`, [gm])
await A.rpc(u, 'account_bootstrap', {}); await A.rpc(u, 'save_put', { p_data: { gold: 77, bag: Array(48).fill(null), eq: {} }, p_rev: 0 })
const r0 = await A.rpc(gm, 'gm_restart_set', { p_ch: 'beta', p_minutes: 30, p_reason: '舊排程', p_msg: '', p_min_v: 0 })
const snap = async () => JSON.stringify([(await A.db.query('select user_id, data, rev, updated_at from public.saves order by user_id')).rows, (await A.db.query(`select k, v from public.game_config order by k`)).rows,
    (await A.db.query('select id, role, banned, name from public.profiles order by id')).rows, (await A.db.query('select id, ch, at, reason, msg, min_v, created_by, cancelled_at from public.restarts order by id')).rows])
const before = await snap()
await A.db.exec(patch); await A.db.exec(patch); await A.refresh()
const kept = (await snap()) === before
const legacy = (await A.rpc(u, 'restart_state', { p_ch: 'beta' })).body
const oldGm = (await A.rpc(gm, 'gm_restart_set', { p_ch: 'beta', p_minutes: 10, p_reason: '舊介面', p_msg: '', p_min_v: 0 })).body
const B = await boot({ sql: [S, L] })
const CR = String.fromCharCode(13), a = await sig(A.db), b = await sig(B.db), ma = new Map(a.map((x) => [x.k, x.v.split(CR).join('')])), mb = new Map(b.map((x) => [x.k, x.v.split(CR).join('')]))
const diff = [...new Set([...ma.keys(), ...mb.keys()])].filter((k) => ma.get(k) !== mb.get(k))
const okLegacy = r0.body.ok && legacy.next && legacy.next.lock === 720 && legacy.lock === 720, okOld = oldGm.ok === true && oldGm.lock === 300
console.log(`patch-121.sql ${(patch.length / 1024).toFixed(1)} KB；變更的函式：${changed.map((x) => x.name).join('、')}`)
console.log(`${ref}＋更新檔（執行兩次） vs 整份新版：${diff.length ? '不同 ✗ ' + diff.join('、') : '完全相同 ✓'}；既有存檔／設定／帳號／重啟紀錄${kept ? '沒有變動 ✓' : '被改動 ✗'}；舊排程照舊 12 分鐘${okLegacy ? ' ✓' : ' ✗'}；舊版 GM 介面（5 個參數）可排、停止入場 5 分鐘${okOld ? ' ✓' : ' ✗ ' + JSON.stringify(oldGm)}`)
process.exit(!diff.length && kept && okLegacy && okOld ? 0 : 1)
