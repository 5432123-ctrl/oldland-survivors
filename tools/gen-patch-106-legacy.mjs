// 產生 v1.0.6「舊版訪客進度移植（玩家申請、GM 審核）」的資料庫更新檔，並在 PGlite 演練：
// 「線上目前的版本（預設 aefecac＝已套用的 v1.0.6）＋更新檔（執行兩次）」和「整份新版 schema.sql」的函式、權限、資料表、索引、設定必須完全相同；
// 既有存檔、帳號、設定、郵件、履歷一個位元組都不變；更新後照常開遊戲、出征、結算；移植申請可以送出、GM 看得到。
//   node tools/gen-patch-106-legacy.mjs [舊版 commit=aefecac] [輸出檔=supabase/patch-v1.0.6-legacy.sql]
//   v1.0.6b（名稱衝突提示）：node tools/gen-patch-106-legacy.mjs 4cd4ed7 supabase/patch-v1.0.6b-legacy-name.sql
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const root = new URL('..', import.meta.url), ref = process.argv[2] || 'aefecac', out = process.argv[3] || 'supabase/patch-v1.0.6-legacy.sql'
const read = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
const show = (f) => execSync(`git show ${ref}:${f}`, { encoding: 'utf8', cwd: root, maxBuffer: 1 << 26 }).replace(/\r\n/g, '\n')
const has = (f) => fs.existsSync(new URL(f, root)), S = read('supabase/schema.sql'), O = show('supabase/schema.sql'), L = read('supabase/loot.sql'), LB = has('supabase/loot-beta.sql') ? read('supabase/loot-beta.sql') : ''
const fns = (src) => { const m = new Map(), re = /^create or replace function public\.(\w+)\(/gm; let x
    while ((x = re.exec(src))) { const e = src.indexOf('$$;', src.indexOf('$$', x.index) + 2); if (e < 0) throw new Error('找不到結尾 ' + x[1]); let b = e + 3
        for (;;) { const nl = src.indexOf('\n', b + 1), line = src.slice(b + 1, nl < 0 ? src.length : nl); if (/^(revoke|grant) /.test(line)) b = nl; else break }
        const k = x[1] + src.slice(x.index, src.indexOf(')', x.index)); m.set(k, { name: x[1], text: src.slice(x.index, b) + '\n' }) }
    return m }
const oldF = fns(O), newF = fns(S), changed = [...newF].filter(([k, v]) => !oldF.has(k) || oldF.get(k).text !== v.text).map(([, v]) => v)
const gone = [...oldF.keys()].filter((k) => !newF.has(k)); if (gone.length) throw new Error('舊版有、新版沒有的函式（更新檔不會處理）：' + gone.join('、'))
const cut = (a, b) => { const i = S.indexOf(a), j = S.indexOf(b, i); if (i < 0 || j < 0) throw new Error('找不到 ' + a); return S.slice(i, S.indexOf('\n', j) + 1) }
const table = cut('create table if not exists public.legacy_claims (', 'revoke all on public.legacy_claims from anon, authenticated;')
const grants = cut('revoke execute on function public._legacy_fp(jsonb)', 'grant execute on function public.legacy_submit(jsonb)')
const patch = `-- OLDLAND Survivors 資料庫更新：v1.0.6 舊版訪客進度移植（玩家申請、GM 審核）。由 tools/gen-patch-106-legacy.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。不會改動任何存檔、帳號、資產或既有設定：
--   新增資料表 legacy_claims（移植申請；用戶端不能直接讀寫）；新增 legacy_submit（玩家送出申請，只記錄、不寫資產）、
--   gm_legacy_list／gm_legacy_get／gm_legacy_decide（GM 審核；核准時才由伺服器寫入目標帳號，先備份存檔、記資產履歷 migrate）；
--   account_bootstrap 多回傳最近一筆申請的狀態；回收與資產查詢把「舊版訪客資料移植（migrate）」算進來源。
--   遊戲規則、掉落、強化、經濟都不變。
--   變更／新增的函式：${changed.map((x) => x.name).join('、')}
begin;
${table}
${changed.map((x) => x.text).join('\n')}
${grants}commit;
`
fs.writeFileSync(new URL(out, root), patch)
// 演練
const sig = async (db) => [...(await db.query(`select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' k, pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '') v from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f' order by 1`)).rows,
    ...(await db.query(`select 'cfg:' || k k, v::text v from public.game_config order by k`)).rows,
    ...(await db.query(`select 'tbl:' || c.relname k, c.relrowsecurity::text || coalesce(c.relacl::text, '') || (select string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod) || ':' || a.attnotnull, ',' order by a.attname) from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped) v from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' order by 1`)).rows,
    ...(await db.query(`select 'con:' || conrelid::regclass || '.' || conname k, pg_get_constraintdef(oid) v from pg_constraint where connamespace = 'public'::regnamespace order by 1`)).rows,
    ...(await db.query(`select 'idx:' || indexname k, indexdef v from pg_indexes where schemaname = 'public' order by 1`)).rows]
const A = await boot({ sql: [O, L, LB] })
const u = await A.user('p@example.com'); await A.rpc(u, 'account_bootstrap', {})
await A.rpc(u, 'save_put', { p_data: { gold: 77, bag: Array(48).fill(null), eq: {} }, p_rev: 0 })
await A.db.query(`update public.saves set data = data || '{"uid": 3, "eq": {"belt": {"u": 1, "k": "g_belt3", "e": 5}}, "box": [{"u": 2, "k": "g_foot3"}, {"u": 3, "k": "w_sword1"}]}'::jsonb`)
const g = await A.anon(); await A.rpc(g, 'account_bootstrap', {})
const snap = async () => JSON.stringify([(await A.db.query('select user_id, data, rev, updated_at from public.saves order by user_id')).rows, (await A.db.query(`select k, v from public.game_config order by k`)).rows, (await A.db.query('select id, role, banned, name, guest from public.profiles order by id')).rows,
    (await A.db.query('select count(*) c from public.mails')).rows, (await A.db.query('select count(*) c from public.audit_log')).rows, (await A.db.query('select count(*) c from public.asset_log')).rows])
const before = await snap()
await A.db.exec(patch); await A.db.exec(patch); await A.refresh()
const B = await boot({ sql: [S, L, LB] })
const CR = String.fromCharCode(13), a = await sig(A.db), b = await sig(B.db), ma = new Map(a.map((x) => [x.k, x.v.split(CR).join('')])), mb = new Map(b.map((x) => [x.k, x.v.split(CR).join('')]))
const diff = [...new Set([...ma.keys(), ...mb.keys()])].filter((k) => ma.get(k) !== mb.get(k))
const kept = (await snap()) === before
// 更新後：照常開遊戲、出征、結算
let r = await A.rpc(u, 'account_bootstrap', {}); const boot1 = r.status === 200 && r.body.legacy === null
r = await A.rpc(u, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }); const run = r.body.run
await A.db.query(`update public.runs set started_at = started_at - interval '700 seconds', loot = '[["g_sword1",1,0]]'::jsonb, lords = 1`)
const sv = (await A.db.query('select rev from public.saves where user_id = $1', [u])).rows[0]
r = await A.rpc(u, 'run_settle', { p_run: run, p_rev: sv.rev, p_t: 660, p_gold: 100, p_kills: 100, p_won: true, p_hp50: false, p_king: true, p_first: true })
const live = r.status === 200 && r.body.ok === true
// 訪客送出申請 → 只記錄、不寫資產；開遊戲看得到審核中（存檔世代跟著資料庫目前的 epoch）
const ep = (await A.rpc(g, 'account_bootstrap', {})).body.epoch | 0 || 1
const sg = JSON.stringify((await A.db.query('select data from public.saves where user_id = $1', [g])).rows)
r = await A.rpc(g, 'legacy_submit', { p_data: { ep, name: '舊勇者', gold: 50, wins: 3, bag: [{ u: 1, k: 'g_sword1', e: 2 }], eq: {} } })
const sub = r.status === 200 && r.body.ok === true && JSON.stringify((await A.db.query('select data from public.saves where user_id = $1', [g])).rows) === sg
r = await A.rpc(g, 'account_bootstrap', {}); const pend = r.body.legacy && r.body.legacy.state === 'pending'
const same = !diff.length
console.log(`patch-v1.0.6-legacy.sql ${(patch.length / 1024).toFixed(1)} KB；變更／新增的函式：${changed.map((x) => x.name).join('、')}`)
console.log(`${ref}＋更新檔（執行兩次） vs 整份新版：${same ? '完全相同 ✓' : '不同 ✗'}；既有存檔／設定／帳號／郵件／履歷${kept ? '沒有變動 ✓' : '被改動 ✗'}；開遊戲${boot1 ? ' ✓' : ' ✗'}；出征結算${live ? ' ✓' : ' ✗ ' + JSON.stringify(r.body)}；送出申請不動資產${sub ? ' ✓' : ' ✗'}；審核中狀態${pend ? ' ✓' : ' ✗'}`)
if (!same) { console.log('不同的項目：', diff.join('、')); const k = diff[0], x = ma.get(k) || '', y = mb.get(k) || ''; let i = 0; while (x[i] === y[i]) i++; console.log(k, JSON.stringify(x.slice(Math.max(0, i - 60), i + 120)), JSON.stringify(y.slice(Math.max(0, i - 60), i + 120))) }
process.exit(same && kept && live && boot1 && sub && pend ? 0 : 1)
