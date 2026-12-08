// v1.4.6 資料庫更新檔（二）：戰利品寄存信（背包放不下的戰利品寄到信箱，48 小時內領取；取消自動進暫存箱與自動出售）
//   node tools/gen-patch-146b.mjs [線上目前的版本 commit=HEAD]  →  supabase/patch-v1.4.6b.sql、supabase/patch-v1.4.6b-rollback.sql
// 線上目前的版本 = v1.4.5 ＋ patch-v1.4.6.sql（dg_fast_get），也就是 v1.4.6 分支加入寄存信之前的 schema.sql。PGlite 演練：
//   1. 線上版本＋更新檔（執行兩次）＝ 整份新版 schema.sql，既有存檔、信件、帳號一個位元組都不變
//   2. 線上版本＋更新檔＋還原檔（執行兩次）＝ 線上版本（mails 新增的欄位與索引保留，舊函式不使用）
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const root = new URL('..', import.meta.url), ref = process.argv[2] || 'HEAD'
const read = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
const show = (f) => execSync(`git show ${ref}:${f}`, { encoding: 'utf8', cwd: root, maxBuffer: 1 << 26 }).replace(/\r\n/g, '\n')
const S = read('supabase/schema.sql'), L = read('supabase/loot.sql'), O = show('supabase/schema.sql'), OL = show('supabase/loot.sql')
const fns = (src) => { const m = new Map(), re = /^create or replace function public\.(\w+)\(/gm; let x
    while ((x = re.exec(src))) { const e = src.indexOf('$$;', src.indexOf('$$', x.index) + 2); m.set(x[1], src.slice(x.index, e + 3)) }
    return m }
const oldF = fns(O), newF = fns(S)
const changed = [...newF.keys()].filter((k) => oldF.has(k) && oldF.get(k) !== newF.get(k)), added = [...newF.keys()].filter((k) => !oldF.has(k)), removed = [...oldF.keys()].filter((k) => !newF.has(k))
const expC = ['_bag_add', '_run_finish', 'run_claim', '_mail_row', 'mail_count', 'mail_list', 'mail_claim', '_recall_match', 'gm_assets', 'gm_scan'].sort().join(), expA = ['_loot_put', '_loot_mail', '_mail_expire', '_mail_give_loot'].sort().join()
if (changed.slice().sort().join() !== expC || added.slice().sort().join() !== expA || removed.length) throw new Error(`函式變動和預期不同：新增 ${added} 變更 ${changed} 刪除 ${removed}`)
const ddl = S.match(/^alter table public\.mails add column if not exists .*$|^create index if not exists mails_exp .*$/gm)
const rv = S.match(/^revoke execute on function public\._loot_put.*$/m)[0]
if (ddl.length !== 5) throw new Error('mails 欄位段落不對')
const order = (names, src) => names.slice().sort((a, b) => src.indexOf(`function public.${a}(`) - src.indexOf(`function public.${b}(`))
const body = order([...added, ...changed], S).map((k) => newF.get(k)).join('\n\n')
const patch = `-- OLDLAND Survivors 資料庫更新 v1.4.6（二）：戰利品寄存信。由 tools/gen-patch-146b.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。前提：patch-v1.4.6.sql 已執行。
-- 副本結算時背包放不下的戰利品不再進暫存箱、不再自動出售，改寄到信箱（寄出後 48 小時內領取，逾期由伺服器清除）。
-- mails 新增 kind／expires_at／expired_at／lost 欄位（既有信件都是 null，規則不變）；變更 ${changed.length} 個函式、新增 ${added.length} 個內部函式。不改任何存檔、信件或設定。
-- 回退：執行 supabase/patch-v1.4.6b-rollback.sql。
begin;
${ddl.join('\n')}

${body}

${rv}
commit;
`
const rollback = `-- OLDLAND Survivors 資料庫還原 v1.4.6（二）→ v1.4.6（一）。由 tools/gen-patch-146b.mjs 產生，請勿手動修改。可重複執行。
-- 結算恢復「背包 → 暫存箱 → 折成金幣」；已寄出的寄存信保留在信箱，舊版領取規則照常可以領（不再有期限）。mails 新增的欄位保留。
begin;
${order(changed, O).map((k) => oldF.get(k)).join('\n\n')}

drop function if exists public._loot_put(jsonb, text, integer, jsonb, jsonb);
drop function if exists public._loot_mail(uuid, uuid, text, integer, jsonb);
drop function if exists public._mail_expire(uuid);
drop function if exists public._mail_give_loot(jsonb, jsonb, jsonb);
commit;
`
fs.writeFileSync(new URL('supabase/patch-v1.4.6b.sql', root), patch)
fs.writeFileSync(new URL('supabase/patch-v1.4.6b-rollback.sql', root), rollback)
const CR = String.fromCharCode(13)
const sig = async (db) => new Map([...(await db.query(`select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' k, pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '') v from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f' order by 1`)).rows,
    ...(await db.query(`select 'cfg:' || k k, case when k = 'spec' then 'random' else v::text end v from public.game_config order by k`)).rows,
    ...(await db.query(`select 'col:' || table_name || '.' || column_name k, data_type || coalesce(column_default, '') v from information_schema.columns where table_schema = 'public' order by 1`)).rows,
    ...(await db.query(`select 'idx:' || indexname k, indexdef v from pg_indexes where schemaname = 'public' order by 1`)).rows].map((x) => [x.k, String(x.v).split(CR).join('').replace(/\{([^{}]*=[^{}]*)\}$/, (m, g) => '{' + g.split(',').sort().join(',') + '}')]))
const diff = (a, b) => [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k))
const seed = async (A) => {
    const u = await A.user('p@example.com'); await A.rpc(u, 'account_bootstrap', {})
    await A.rpc(u, 'save_put', { p_data: { gold: 77, bag: Array(48).fill(null), eq: {} }, p_rev: 0 })
    await A.db.query(`insert into public.mails (user_id, sender, title, body, items) values ($1, 'GM', '補償', '', '[{"k":"gold","n":5}]')`, [u])
    return u
}
const snap = async (A) => JSON.stringify([(await A.db.query('select user_id, data, rev, updated_at from public.saves order by user_id')).rows,
    (await A.db.query('select id, user_id, sender, title, body, items, created_at, read_at, claimed_at, deleted_at from public.mails order by id')).rows,
    (await A.db.query('select id, role, banned, name from public.profiles order by id')).rows])
const A = await boot({ sql: [O, OL] }), u = await seed(A), s0 = await snap(A), sigOld = await sig(A.db)
await A.db.exec(patch); await A.db.exec(patch); await A.refresh()
const B = await boot({ sql: [S, L] }), d1 = diff(await sig(A.db), await sig(B.db)), k1 = (await snap(A)) === s0
const ml = (await A.rpc(u, 'mail_list', {})).body, live = Array.isArray(ml) && ml.length === 1 && !('exp' in ml[0])
await A.db.exec(rollback); await A.db.exec(rollback); await A.refresh()
const d2 = diff(await sig(A.db), sigOld).filter((k) => !/^col:mails\.(kind|expires_at|expired_at|lost)$|^idx:mails_exp$/.test(k)), k2 = (await snap(A)) === s0
console.log(`patch-v1.4.6b.sql ${(patch.length / 1024).toFixed(1)} KB；新增 ${added}；變更 ${changed}`)
console.log(`1. ${ref}＋更新檔（兩次） vs 新版 schema：${d1.length ? '不同 ✗ ' + d1.join('、') : '完全相同 ✓'}；資料${k1 ? '沒變 ✓' : '被改動 ✗'}；舊信件 ${live ? '正常 ✓' : '異常 ✗ ' + JSON.stringify(ml)}`)
console.log(`2. 還原檔（兩次） vs ${ref}：${d2.length ? '不同 ✗ ' + d2.join('、') : '完全相同 ✓（mails 新欄位保留）'}；資料${k2 ? '沒變 ✓' : '被改動 ✗'}`)
process.exit(!d1.length && !d2.length && k1 && k2 && live ? 0 : 1)
