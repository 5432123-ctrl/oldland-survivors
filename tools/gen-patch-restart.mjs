// 產生「全服重啟」的資料庫更新檔（只含 schema.sql 有變更的函式＋新增的「全服重啟」區段），並在 PGlite 演練：
// 「線上目前的版本（預設 HEAD）＋更新檔（執行兩次）」和「整份新版 schema.sql」的函式、權限、設定必須完全相同；既有存檔與設定一個位元組都不變。
//   node tools/gen-patch-restart.mjs [舊版 commit=HEAD]  →  supabase/patch-restart.sql
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const root = new URL('..', import.meta.url), ref = process.argv[2] || 'HEAD'
const read = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
const show = (f) => execSync(`git show ${ref}:${f}`, { encoding: 'utf8', cwd: root, maxBuffer: 1 << 26 }).replace(/\r\n/g, '\n')
const has = (f) => fs.existsSync(new URL(f, root)), S = read('supabase/schema.sql'), L = read('supabase/loot.sql'), LB = has('supabase/loot-beta.sql') ? read('supabase/loot-beta.sql') : '' // loot-beta.sql 只在測試期間存在
const fn = (name) => { const a = S.indexOf(`create or replace function public.${name}(`); if (a < 0) throw new Error('找不到 ' + name); const b = S.indexOf('\nend $$;', a); if (b < 0) throw new Error('找不到結尾 ' + name); return S.slice(a, b + 8) + '\n' }
// 加上「重啟後的舊版用戶端不能執行」檢查的函式（內容其餘不變）
const GATED = ['rename_with_item', 'enhance_item', 'run_start', 'run_drop', 'run_settle', 'run_respin', 'tester_supply', 'use_jobbook', 'mail_claim', 'wh_move', 'shop_buy', 'shop_sell']
const mark = '-- ───────────────────────── 全服重啟（GM；v1.0.3）', at = S.indexOf(mark); if (at < 0) throw new Error('schema.sql 裡找不到「全服重啟」區段')
const patch = `-- OLDLAND Survivors 資料庫更新：GM 全服重啟。由 tools/gen-patch-restart.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。不會動到任何存檔、設定或既有資料：
--   新增 restarts 資料表、game_config 'restart'（lock 720 秒、prod false＝正式站尚未開放）與重啟相關函式；
--   下列既有函式只多了一行「全服重啟後還沒重新載入／版本過舊的用戶端不能執行」的檢查（${GATED.join('、')}）。
--   還沒有任何重啟執行過之前，這些檢查對所有玩家（含正式站目前的舊版用戶端）完全沒有作用。
begin;
${GATED.map(fn).join('\n')}
${S.slice(at)}
commit;
`
fs.writeFileSync(new URL('supabase/patch-restart.sql', root), patch)
// 演練
const sig = async (db) => [...(await db.query(`select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' k, pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '') v from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f' order by 1`)).rows,
    ...(await db.query(`select 'cfg:' || k k, v::text v from public.game_config order by k`)).rows,
    ...(await db.query(`select 'tbl:' || c.relname k, c.relrowsecurity::text || coalesce(c.relacl::text, '') || (select string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod) || ':' || a.attnotnull, ',' order by a.attnum) from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped) v from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' order by 1`)).rows,
    ...(await db.query(`select 'idx:' || indexname k, indexdef v from pg_indexes where schemaname = 'public' order by 1`)).rows]
const A = await boot({ sql: [show('supabase/schema.sql'), L, LB] })
const u = await A.user('p@example.com'); await A.rpc(u, 'account_bootstrap', {})
await A.rpc(u, 'save_put', { p_data: { gold: 77, bag: Array(48).fill(null), eq: {} }, p_rev: 0 })
const snap = async () => JSON.stringify([(await A.db.query('select user_id, data, rev from public.saves')).rows, (await A.db.query(`select k, v from public.game_config order by k`)).rows, (await A.db.query('select id, role, banned, name from public.profiles')).rows])
const before = await snap()
await A.db.exec(patch); await A.db.exec(patch); await A.refresh()
const B = await boot({ sql: [S, L, LB] })
const CR = String.fromCharCode(13), a = await sig(A.db), b = await sig(B.db), ma = new Map(a.map((x) => [x.k, x.v.split(CR).join('')])), mb = new Map(b.map((x) => [x.k, x.v.split(CR).join('')]))
const diff = [...new Set([...ma.keys(), ...mb.keys()])].filter((k) => ma.get(k) !== mb.get(k))
const after = JSON.parse(await snap()), b0 = JSON.parse(before)
const kept = JSON.stringify(after[0]) === JSON.stringify(b0[0]) && JSON.stringify(after[2]) === JSON.stringify(b0[2]) && JSON.stringify(after[1].filter((x) => x.k !== 'restart')) === JSON.stringify(b0[1])
// 更新後、沒有任何重啟：舊版用戶端（沒有版本標頭）照常出征
const r = await A.rpc(u, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }), live = r.status === 200 && r.body.ok === true
const same = !diff.length
console.log(`patch-restart.sql ${(patch.length / 1024).toFixed(0)} KB；${ref}＋更新檔（執行兩次） vs 整份新版：${same ? '完全相同 ✓' : '不同 ✗'}；既有存檔／設定／帳號${kept ? '沒有變動 ✓' : '被改動 ✗'}；舊版用戶端照常出征${live ? ' ✓' : ' ✗'}`)
if (!same) { console.log('不同的項目：', diff.join('、')); const k = diff[0], x = ma.get(k) || '', y = mb.get(k) || ''; let i = 0; while (x[i] === y[i]) i++; console.log(k, JSON.stringify(x.slice(Math.max(0, i - 60), i + 120)), JSON.stringify(y.slice(Math.max(0, i - 60), i + 120))) }
process.exit(same && kept && live ? 0 : 1)
