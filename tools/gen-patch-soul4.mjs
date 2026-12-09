// 資料庫更新檔：招魂第四輪——村莊魂魄展示的展示憑證（_soul_vtok／_soul_vt、tf_state 多回傳 vt）與核對（soul_show_ok，唯讀、不寫入）。
//   node tools/gen-patch-soul4.mjs [線上目前的版本 commit=d95c7b4]  →  supabase/patch-soul4.sql、supabase/patch-soul4-rollback.sql
// PGlite 演練：線上版本＋更新檔（兩次）＝ 整份新版 schema.sql；還原檔（兩次）回到線上版本
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const root = new URL('..', import.meta.url), ref = process.argv[2] || 'd95c7b4'
const read = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
const show = (f) => execSync(`git show ${ref}:${f}`, { encoding: 'utf8', cwd: root, maxBuffer: 1 << 26 }).replace(/\r\n/g, '\n')
const S = read('supabase/schema.sql'), L = read('supabase/loot.sql'), LB = read('supabase/loot-beta.sql'), O = show('supabase/schema.sql'), OL = show('supabase/loot.sql'), OLB = show('supabase/loot-beta.sql')
const fns = (src) => { const m = new Map(), re = /^create or replace function public\.(\w+)\(/gm; let x
    while ((x = re.exec(src))) { const e = src.indexOf('$$;', src.indexOf('$$', x.index) + 2); m.set(x[1], src.slice(x.index, e + 3)) }
    return m }
const oldF = fns(O), newF = fns(S)
const changed = [...newF.keys()].filter((k) => oldF.has(k) && oldF.get(k) !== newF.get(k)).sort(), added = [...newF.keys()].filter((k) => !oldF.has(k)).sort(), removed = [...oldF.keys()].filter((k) => !newF.has(k)).sort()
if (changed.join() !== 'tf_state' || added.join() !== '_soul_vt,_soul_vtok,soul_show_ok' || removed.length) throw new Error(`函式變動和預期不同：新增 ${added} 變更 ${changed} 刪除 ${removed}`)
if (L !== OL || LB !== OLB) throw new Error('loot.sql／loot-beta.sql 不應該變動')
const H = '-- ───────────────────────── 招魂・魂魄・融合・收藏', at = S.indexOf(H)
if (at < 0 || S.slice(0, at) !== O.slice(0, O.indexOf(H))) throw new Error('招魂段落以外有變動')
const sec = S.slice(at).trimEnd()
for (const m of sec.matchAll(/\b(update\s+public\.\w+[^;]*?|delete\s+from\s+public\.\w+[^;]*?);/gis)) if (!/\bwhere\b/i.test(m[1])) throw new Error('招魂段落有沒帶 where 的 update／delete（正式資料庫有 pg_safeupdate）')
const patch = `-- OLDLAND Survivors 資料庫更新：招魂第四輪（村莊魂魄展示的展示憑證與核對）。由 tools/gen-patch-soul4.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。loot.sql／loot-beta.sql 不變。不改任何資料。
-- 1. tf_state 多回傳 vt：{ 魂魄: 展示憑證 }，只有目前這一站已收服的魂魄（憑證 = 伺服器密鑰＋站別＋名稱＋魂魄的雜湊前 16 字）。
-- 2. soul_show_ok([[名稱, 魂魄, 憑證], …])：別人看到村莊裡的魂魄時批次核對（最多 40 筆；不讀玩家資料表、不寫入）。這一站的招魂開關 off 時一律不成立。
-- 正式站的開關仍是 off：正式站不會出現任何魂魄展示。回退：supabase/patch-soul4-rollback.sql。
begin;
${sec}
commit;
`
const rollback = `-- OLDLAND Survivors 資料庫還原：把招魂第四輪還原成 ${ref} 的版本。由 tools/gen-patch-soul4.mjs 產生，請勿手動修改。可重複執行。
begin;
${oldF.get('tf_state')}

drop function if exists public.soul_show_ok(jsonb);
drop function if exists public._soul_vt(uuid);
drop function if exists public._soul_vtok(text, text, text);
commit;
`
fs.writeFileSync(new URL('supabase/patch-soul4.sql', root), patch)
fs.writeFileSync(new URL('supabase/patch-soul4-rollback.sql', root), rollback)
const CR = String.fromCharCode(13)
const sig = async (db) => new Map([...(await db.query(`select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' k, pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '') v from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' order by 1`)).rows,
    ...(await db.query(`select 'cfg:' || k k, case when k = 'spec' then 'random' else v::text end v from public.game_config order by k`)).rows,
    ...(await db.query(`select 'col:' || table_name || '.' || column_name k, data_type || coalesce(column_default, '') || is_nullable v from information_schema.columns where table_schema = 'public' order by 1`)).rows,
    ...(await db.query(`select 'acl:' || c.relname k, coalesce(c.relacl::text, '') || c.relrowsecurity v from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' order by 1`)).rows].map((x) => [x.k, String(x.v).split(CR).join('').replace(/\{([^{}]*=[^{}]*)\}/g, (m, g) => '{' + g.split(',').sort().join(',') + '}')]))
const diff = (a, b) => [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k))
const A = await boot({ sql: [O, OL, OLB] }), sigOld = await sig(A.db)
await A.db.exec(patch); await A.db.exec(patch); await A.refresh()
const B = await boot({ sql: [S, L, LB] }), d1 = diff(await sig(A.db), await sig(B.db))
await A.db.exec(rollback); await A.db.exec(rollback); await A.refresh()
const d2 = diff(await sig(A.db), sigOld)
console.log(`patch-soul4.sql ${(patch.length / 1024).toFixed(1)} KB、patch-soul4-rollback.sql ${(rollback.length / 1024).toFixed(1)} KB；新增 ${added}；變更 ${changed}`)
console.log(`1. ${ref}＋更新檔（兩次） vs 新版 schema：${d1.length ? '不同 ✗ ' + d1.join('、') : '完全相同 ✓'}`)
console.log(`2. 還原檔（兩次） vs ${ref}：${d2.length ? '不同 ✗ ' + d2.join('、') : '完全相同 ✓'}`)
process.exit(!d1.length && !d2.length ? 0 : 1)
