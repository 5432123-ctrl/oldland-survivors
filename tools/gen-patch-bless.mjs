// 資料庫更新檔：v1.9.0 破碎精華・祝福強化石（Beta）。
//   node tools/gen-patch-bless.mjs [線上目前的版本 commit=819eb5c]  →  supabase/patch-bless.sql、supabase/patch-bless-rollback.sql
// 內容：新段落「破碎精華・祝福強化石」（測試錢包欄位、bless 開關、bless_log、強化／合成／測試工坊／GM 統計函式），
//   擺攤整包上架堆疊道具（stall_open／stall_view／stall_buy／_stall_shut），GM 信件在玩家資產關閉時拒絕寄送新道具（gm_mail_send）。
//   掉落設定只更新 loot-beta.sql（測試玩家／GM），正式設定 loot.sql 不變。
// PGlite 演練：線上版本＋更新檔（兩次）＋新 loot-beta.sql ＝ 整份新版；還原檔（兩次）＋舊 loot-beta.sql 回到線上版本
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const root = new URL('..', import.meta.url), ref = process.argv[2] || '819eb5c'
const read = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
const show = (f) => execSync(`git show ${ref}:${f}`, { encoding: 'utf8', cwd: root, maxBuffer: 1 << 26 }).replace(/\r\n/g, '\n')
const S = read('supabase/schema.sql'), L = read('supabase/loot.sql'), LB = read('supabase/loot-beta.sql'), O = show('supabase/schema.sql'), OL = show('supabase/loot.sql'), OLB = show('supabase/loot-beta.sql')
const fns = (src) => { const m = new Map(), re = /^create or replace function public\.(\w+)\(/gm; let x
    while ((x = re.exec(src))) { const e = src.indexOf('$$;', src.indexOf('$$', x.index) + 2); m.set(x[1], src.slice(x.index, e + 3)) }
    return m }
const oldF = fns(O), newF = fns(S)
const changed = [...newF.keys()].filter((k) => oldF.has(k) && oldF.get(k) !== newF.get(k)).sort(), added = [...newF.keys()].filter((k) => !oldF.has(k)).sort(), removed = [...oldF.keys()].filter((k) => !newF.has(k)).sort()
const CH = '_stall_shut,gm_mail_send,stall_buy,stall_open,stall_view'
const AD = '_bl_bag,_bl_cost,_bl_log,_bl_real,_bl_shards,_bl_test,_bl_tw,bless_craft,bless_kit,bless_state,bless_t_craft,bless_t_enh,enhance_bless,gm_bless_set,gm_bless_stats'
if (changed.join() !== CH || added.join() !== AD || removed.length) throw new Error(`函式變動和預期不同：新增 ${added} 變更 ${changed} 刪除 ${removed}`)
if (L !== OL) throw new Error('loot.sql（正式設定）不應該變動')
const H = '-- ───────────────────────── 破碎精華・祝福強化石', at = S.indexOf(H)
{ let t = S.slice(0, at); for (const k of changed) t = t.replace(newF.get(k), () => oldF.get(k)); if (at < 0 || t.trimEnd() !== O.trimEnd()) throw new Error('新段落與變更的函式以外有變動') }
const sec = S.slice(at).trimEnd()
for (const src of [sec, ...changed.map((k) => newF.get(k))]) for (const m of src.matchAll(/\b(update\s+public\.\w+[^;]*?|delete\s+from\s+public\.\w+[^;]*?);/gis)) if (!/\bwhere\b/i.test(m[1])) throw new Error('有沒帶 where 的 update／delete（正式資料庫有 pg_safeupdate）：' + m[1].slice(0, 80))
const patch = `-- OLDLAND Survivors 資料庫更新：v1.9.0 破碎精華・祝福強化石（Beta）。由 tools/gen-patch-bless.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行），之後再執行 supabase/loot-beta.sql（只有測試玩家／GM 的設定）。正式設定 loot.sql 不變。
-- 1. 新段落：Beta 測試錢包（soul_tdia）加上測試強化石／精華／祝福強化石／測試裝備；開關 game_config 'bless'（玩家資產 prod = off、Beta 測試工坊 = tester）；bless_log；
--    enhance_bless（一般強化破碎產出精華、祝福強化）、bless_craft、bless_state、bless_kit／bless_t_enh／bless_t_craft（Beta 測試工坊，只扣測試錢包）、gm_bless_stats、gm_bless_set。
-- 2. 擺攤：破碎精華、祝福強化石可以整包上架（只在玩家資產開放時）；收攤原數量寄回。裝備的擺攤規則不變。
-- 3. GM 信件：玩家資產關閉（off）時不能寄破碎精華與祝福強化石。
-- 舊的 enhance_item 不變（舊版用戶端照常）。正式站的開關是 off：正式站玩家看不到也用不到任何新功能。回退：supabase/patch-bless-rollback.sql。
begin;
${changed.map((k) => newF.get(k)).join('\n\n')}

${sec}
commit;
`
const rollback = `-- OLDLAND Survivors 資料庫還原：把 v1.9.0 破碎精華・祝福強化石還原成 ${ref} 的版本。由 tools/gen-patch-bless.mjs 產生，請勿手動修改。可重複執行。
-- 之後再執行 ${ref} 版本的 supabase/loot-beta.sql。測試錢包的新欄位與 bless_log 會一起刪除（只有 Beta 測試資料）。
begin;
${changed.map((k) => oldF.get(k)).join('\n\n')}

${added.map((k) => { const sig = newF.get(k).match(/^create or replace function public\.\w+\(([^)]*)\)/)[1].split(',').map((a) => a.trim().split(/\s+/).slice(1).join(' ').replace(/ default .*/, '')).filter(Boolean).join(', '); return `drop function if exists public.${k}(${sig});` }).join('\n')}
drop table if exists public.bless_log;
alter table public.soul_tdia drop column if exists st, drop column if exists sh, drop column if exists bs, drop column if exists tg, drop column if exists tu, drop column if exists tr;
delete from public.game_config where k = 'bless';
commit;
`
fs.writeFileSync(new URL('supabase/patch-bless.sql', root), patch)
fs.writeFileSync(new URL('supabase/patch-bless-rollback.sql', root), rollback)
const CR = String.fromCharCode(13)
const sig = async (db) => new Map([...(await db.query(`select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' k, pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '') v from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' order by 1`)).rows,
    ...(await db.query(`select 'cfg:' || k k, case when k = 'spec' then 'random' else v::text end v from public.game_config order by k`)).rows,
    ...(await db.query(`select 'col:' || table_name || '.' || column_name k, data_type || coalesce(column_default, '') || is_nullable v from information_schema.columns where table_schema = 'public' order by 1`)).rows,
    ...(await db.query(`select 'acl:' || c.relname k, coalesce(c.relacl::text, '') || c.relrowsecurity v from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' order by 1`)).rows].map((x) => [x.k, String(x.v).split(CR).join('').replace(/\{([^{}]*=[^{}]*)\}/g, (m, g) => '{' + g.split(',').sort().join(',') + '}')]))
const diff = (a, b) => [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k))
const A = await boot({ sql: [O, OL, OLB] }), sigOld = await sig(A.db)
await A.db.exec(patch); await A.db.exec(patch); await A.db.exec(LB); await A.refresh()
const B = await boot({ sql: [S, L, LB] }), d1 = diff(await sig(A.db), await sig(B.db))
await A.db.exec(rollback); await A.db.exec(rollback); await A.db.exec(OLB); await A.refresh()
const d2 = diff(await sig(A.db), sigOld)
console.log(`patch-bless.sql ${(patch.length / 1024).toFixed(1)} KB、patch-bless-rollback.sql ${(rollback.length / 1024).toFixed(1)} KB；新增 ${added.length} 個函式；變更 ${changed}`)
console.log(`1. ${ref}＋更新檔（兩次）＋loot-beta vs 新版 schema：${d1.length ? '不同 ✗ ' + d1.join('、') : '完全相同 ✓'}`)
console.log(`2. 還原檔（兩次）＋舊 loot-beta vs ${ref}：${d2.length ? '不同 ✗ ' + d2.join('、') : '完全相同 ✓'}`)
process.exit(!d1.length && !d2.length ? 0 : 1)
