// 產生 v1.0.5「資產監控・回收・經濟統計」的資料庫更新檔（只含 schema.sql 有變更／新增的函式＋新增的區段），並在 PGlite 演練：
// 「線上目前的版本（預設 v1.0.4）＋更新檔（執行兩次）」和「整份新版 schema.sql」的函式、權限、資料表、索引、設定必須完全相同；
// 既有存檔、帳號與設定一個位元組都不變；更新後舊版用戶端照常出征、結算。
//   node tools/gen-patch-105.mjs [舊版 commit=v1.0.4]  →  supabase/patch-v1.0.5.sql
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const root = new URL('..', import.meta.url), ref = process.argv[2] || 'v1.0.4'
const read = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
const show = (f) => execSync(`git show ${ref}:${f}`, { encoding: 'utf8', cwd: root, maxBuffer: 1 << 26 }).replace(/\r\n/g, '\n')
const has = (f) => fs.existsSync(new URL(f, root)), S = read('supabase/schema.sql'), O = show('supabase/schema.sql'), L = read('supabase/loot.sql'), LB = has('supabase/loot-beta.sql') ? read('supabase/loot-beta.sql') : ''
const mark = '-- ───────────────────────── 資產監控・回收・經濟統計（v1.0.5）', at = S.indexOf(mark); if (at < 0) throw new Error('schema.sql 裡找不到 v1.0.5 區段')
// 區段之前的每個函式（含緊接在後的 revoke／grant），和舊版逐字比對
const fns = (src) => { const m = new Map(), re = /^create or replace function public\.(\w+)\(/gm; let x
    while ((x = re.exec(src))) { const e = src.indexOf('$$;', src.indexOf('$$', x.index) + 2); if (e < 0) throw new Error('找不到結尾 ' + x[1]); let b = e + 3
        for (;;) { const nl = src.indexOf('\n', b + 1), line = src.slice(b + 1, nl < 0 ? src.length : nl); if (/^(revoke|grant) /.test(line)) b = nl; else break }
        const k = x[1] + src.slice(x.index, src.indexOf(')', x.index)); m.set(k, { name: x[1], text: src.slice(x.index, b) + '\n' }) }
    return m }
const oldF = fns(O), newF = fns(S.slice(0, at)), changed = [...newF].filter(([k, v]) => !oldF.has(k) || oldF.get(k).text !== v.text).map(([, v]) => v)
const gone = [...oldF.keys()].filter((k) => !newF.has(k)); if (gone.length) throw new Error('舊版有、新版沒有的函式（更新檔不會處理）：' + gone.join('、'))
const patch = `-- OLDLAND Survivors 資料庫更新：v1.0.5 資產監控・回收・經濟統計。由 tools/gen-patch-105.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。不會改動任何存檔、帳號或既有設定：
--   新增 asset_log／econ_daily／econ_snap／asset_flags／recall_cases／recall_items／recall_comps 七張資料表（用戶端讀不到）、
--   game_config 'assets'（exec = "tester"：回收／凍結／返還只能作用在測試帳號，營運確認後才改成 "all"）與 GM 專用函式；
--   下列既有函式只多了「在同一筆交易裡順手記一筆履歷／彙總」與「凍結中的裝備不能強化、販售」，回傳內容與規則不變：
--   ${changed.map((x) => x.name).join('、')}
--   最後替既有裝備建立基準（標成「舊版資產」，不捏造來源）。不回收任何裝備、不發放任何補償。
begin;
${changed.map((x) => x.text).join('\n')}
${S.slice(at)}
commit;
`
fs.writeFileSync(new URL('supabase/patch-v1.0.5.sql', root), patch)
// 演練
const sig = async (db) => [...(await db.query(`select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' k, pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '') v from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f' order by 1`)).rows,
    ...(await db.query(`select 'cfg:' || k k, v::text v from public.game_config order by k`)).rows,
    ...(await db.query(`select 'tbl:' || c.relname k, c.relrowsecurity::text || coalesce(c.relacl::text, '') || (select string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod) || ':' || a.attnotnull, ',' order by a.attnum) from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped) v from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' order by 1`)).rows,
    ...(await db.query(`select 'con:' || conrelid::regclass || '.' || conname k, pg_get_constraintdef(oid) v from pg_constraint where connamespace = 'public'::regnamespace order by 1`)).rows,
    ...(await db.query(`select 'idx:' || indexname k, indexdef v from pg_indexes where schemaname = 'public' order by 1`)).rows]
const A = await boot({ sql: [O, L, LB] })
const u = await A.user('p@example.com'); await A.rpc(u, 'account_bootstrap', {})
await A.rpc(u, 'save_put', { p_data: { gold: 77, bag: Array(48).fill(null), eq: {} }, p_rev: 0 })
await A.db.query(`update public.saves set data = data || '{"uid": 3, "eq": {"belt": {"u": 1, "k": "g_belt3", "e": 5}}, "box": [{"u": 2, "k": "g_foot3"}, {"u": 3, "k": "w_sword1"}]}'::jsonb`)
const snap = async () => JSON.stringify([(await A.db.query('select user_id, data, rev, updated_at from public.saves')).rows, (await A.db.query(`select k, v from public.game_config order by k`)).rows, (await A.db.query('select id, role, banned, name from public.profiles')).rows,
    (await A.db.query('select count(*) c from public.mails')).rows, (await A.db.query('select count(*) c from public.audit_log')).rows])
const before = await snap()
await A.db.exec(patch); await A.db.exec(patch); await A.refresh()
const B = await boot({ sql: [S, L, LB] })
const CR = String.fromCharCode(13), a = await sig(A.db), b = await sig(B.db), ma = new Map(a.map((x) => [x.k, x.v.split(CR).join('')])), mb = new Map(b.map((x) => [x.k, x.v.split(CR).join('')]))
const diff = [...new Set([...ma.keys(), ...mb.keys()])].filter((k) => ma.get(k) !== mb.get(k))
const after = JSON.parse(await snap()), b0 = JSON.parse(before)
const kept = [0, 2, 3, 4].every((i) => JSON.stringify(after[i]) === JSON.stringify(b0[i])) && JSON.stringify(after[1].filter((x) => x.k !== 'assets')) === JSON.stringify(b0[1])
// 基準：既有的 3 件裝備各一筆「舊版資產」，執行兩次不會重複；沒有任何回收、補償
const base = (await A.db.query(`select ev, count(*)::int c from public.asset_log group by 1`)).rows, clean = (await A.db.query(`select (select count(*) from public.recall_cases)::int a, (select count(*) from public.recall_items)::int b, (select count(*) from public.recall_comps)::int c`)).rows[0]
const based = base.length === 1 && base[0].ev === 'legacy' && base[0].c === 3 && clean.a + clean.b + clean.c === 0
// 更新後：舊版用戶端（沒有版本標頭）照常出征、結算
let r = await A.rpc(u, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }); const run = r.body.run
await A.db.query(`update public.runs set started_at = started_at - interval '700 seconds', loot = '[["g_sword1",1,0]]'::jsonb, lords = 1`)
const sv = (await A.db.query('select rev from public.saves')).rows[0]
r = await A.rpc(u, 'run_settle', { p_run: run, p_rev: sv.rev, p_t: 660, p_gold: 100, p_kills: 100, p_won: true, p_hp50: false, p_king: true, p_first: true })
const live = r.status === 200 && r.body.ok === true
const same = !diff.length
console.log(`patch-v1.0.5.sql ${(patch.length / 1024).toFixed(0)} KB；變更的既有函式：${changed.map((x) => x.name).join('、')}`)
console.log(`${ref}＋更新檔（執行兩次） vs 整份新版：${same ? '完全相同 ✓' : '不同 ✗'}；既有存檔／設定／帳號／郵件${kept ? '沒有變動 ✓' : '被改動 ✗'}；基準 3 件舊版資產、沒有回收或補償${based ? ' ✓' : ' ✗ ' + JSON.stringify([base, clean])}；舊版用戶端照常出征結算${live ? ' ✓' : ' ✗ ' + JSON.stringify(r.body)}`)
if (!same) { console.log('不同的項目：', diff.join('、')); const k = diff[0], x = ma.get(k) || '', y = mb.get(k) || ''; let i = 0; while (x[i] === y[i]) i++; console.log(k, JSON.stringify(x.slice(Math.max(0, i - 60), i + 120)), JSON.stringify(y.slice(Math.max(0, i - 60), i + 120))) }
process.exit(same && kept && live && based ? 0 : 1)
