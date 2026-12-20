// 資料庫更新檔：世界 BOSS「血月降臨」（PLAN-006）
//   node tools/gen-patch-wb.mjs [線上目前的版本 commit=ff77819]
//   → supabase/patch-wb.sql            schema.sql 的 @wb-begin～@wb-end 整段：game_config 'wb'（正式站 off、Beta tester）、4 張資料表、15 個函式（v2 加 _wb_sim 與兩個參數的 _wb_next）
//     supabase/patch-wb-rollback.sql   還原：移除函式與設定；資料表保留（場次與獎勵紀錄不刪，之後重新套用會接續）
// 只新增、不修改任何既有函式或資料表：內測服與 Beta 共用同一個資料庫，套用後內測服（wb.on.prod = off）完全照舊。
// PGlite 演練：線上版本＋更新檔（兩次）＝新版 schema 的函式與權限；還原（兩次）＝線上版本的函式；還原後再套用 → 回到新版。
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const root = new URL('..', import.meta.url), ref = process.argv[2] || 'ff77819'
const read = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
const show = (f) => execSync(`git show ${ref}:${f}`, { encoding: 'utf8', cwd: root, maxBuffer: 1 << 26 }).replace(/\r\n/g, '\n')
const S = read('supabase/schema.sql'), L = read('supabase/loot.sql'), O = show('supabase/schema.sql')
const a = S.indexOf('-- @wb-begin'), b = S.indexOf('-- @wb-end')
if (a < 0 || b < a) throw new Error('找不到世界 BOSS 段落')
const sec = S.slice(a, b + '-- @wb-end'.length)
if (S.slice(0, a).trimEnd() !== O.trimEnd()) throw new Error('schema.sql 在世界 BOSS 段落以外和線上版本不同：這個更新檔只處理 @wb 段落')
const fnList = async (B) => (await B.db.query(`select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' sig, md5(pg_get_functiondef(p.oid)) h,
    has_function_privilege('anon', p.oid, 'execute') a, has_function_privilege('authenticated', p.oid, 'execute') u, has_function_privilege('public', p.oid, 'execute') pb
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' order by 1`)).rows.map((r) => `${r.sig} ${r.h} ${r.a}${r.u}${r.pb}`).join('\n')
const N = await boot({ sql: [S, L] }), want = await fnList(N)
const wbF = (await N.db.query(`select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname ~ '^_?wb_' order by 1`)).rows.map((r) => r.sig)
if (wbF.length !== 15) throw new Error('世界 BOSS 函式數量不是 15：' + wbF.length)
const head = (t) => `-- OLDLAND Survivors 資料庫更新：世界 BOSS「血月降臨」（PLAN-006）${t}。由 tools/gen-patch-wb.mjs 產生，請勿手動修改。\n-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行（可重複執行）。不改任何存檔、信件、帳號資料，不修改任何既有函式。\n`
const patch = head('') + `-- 套用後：正式站（內測服）關閉、Beta 站只開放測試玩家／GM。伺服器服務的金鑰另外用 node tools/worldboss/wb-key.mjs 產生（只存雜湊）。\n\n` + sec + '\n'
const rollback = head('的還原') + `-- 移除世界 BOSS 的函式與設定；wb_keys／wb_events／wb_joins／wb_rewards 四張資料表保留（紀錄不刪）。\n\n`
    + wbF.map((s) => `drop function if exists public.${s};`).join('\n') + `\ndelete from public.game_config where k = 'wb';\n`
const T = await boot({ sql: [O, L] }), base = await fnList(T)
const step = async (q, exp, m) => { await T.db.exec(q); const got = await fnList(T); if (got !== exp) throw new Error('演練失敗：' + m) ; console.log('✓ ' + m) }
await step(patch, want, '線上版本＋更新檔＝新版'); await step(patch, want, '重複套用結果相同')
await step(rollback, base, '還原＝線上版本'); await step(rollback, base, '重複還原結果相同'); await step(patch, want, '還原後再套用＝新版')
const cfg = (await T.db.query(`select v -> 'on' o from public.game_config where k = 'wb'`)).rows[0].o
if (cfg.prod !== 'off' || cfg.beta !== 'tester') throw new Error('開關預設值不對')
fs.writeFileSync(new URL('supabase/patch-wb.sql', root), patch); fs.writeFileSync(new URL('supabase/patch-wb-rollback.sql', root), rollback)
console.log(`已產生 supabase/patch-wb.sql（${patch.length} 字）與 patch-wb-rollback.sql；函式 ${wbF.length} 個`)
process.exit(0)
