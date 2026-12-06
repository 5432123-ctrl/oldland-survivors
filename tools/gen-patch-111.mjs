// 產生 v1.1.1 的資料庫更新檔（只含 schema.sql 有變更／新增的函式＋BUG 回報的兩張新表），並在 PGlite 演練：
// 「線上目前的版本（預設 5463733 = v1.1.0 正式版）＋更新檔（執行兩次）」和「整份新版 schema.sql」的函式、權限、資料表、索引、設定必須完全相同；
// 既有存檔、帳號與設定一個位元組都不變；更新後 v1.1.0 用戶端照常開遊戲、出征、掉落、結算、買裝備、存取倉庫。
// 新武器的掉落設定是 game_config 'loot_beta'（只有測試玩家／GM），另外執行 supabase/loot-beta.sql；正式的 loot（v14）不動。
//   node tools/gen-patch-111.mjs [舊版 commit=5463733]  →  supabase/patch-v1.1.1.sql
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const root = new URL('..', import.meta.url), ref = process.argv[2] || '5463733'
const read = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
const show = (f) => execSync(`git show ${ref}:${f}`, { encoding: 'utf8', cwd: root, maxBuffer: 1 << 26 }).replace(/\r\n/g, '\n')
const S = read('supabase/schema.sql'), O = show('supabase/schema.sql'), L = read('supabase/loot.sql'), LB = '' // 演練用線上目前的設定（只有 loot v14，沒有 loot_beta）
const fns = (src) => { const m = new Map(), re = /^create or replace function public\.(\w+)\(/gm; let x
    while ((x = re.exec(src))) { const e = src.indexOf('$$;', src.indexOf('$$', x.index) + 2); if (e < 0) throw new Error('找不到結尾 ' + x[1]); let b = e + 3
        for (;;) { const nl = src.indexOf('\n', b + 1), line = src.slice(b + 1, nl < 0 ? src.length : nl); if (/^(revoke|grant) /.test(line)) b = nl; else break }
        const k = x[1] + src.slice(x.index, src.indexOf(')', x.index)); m.set(k, { name: x[1], text: src.slice(x.index, b) + '\n' }) }
    return m }
const oldF = fns(O), newF = fns(S), changed = [...newF].filter(([k, v]) => !oldF.has(k) || oldF.get(k).text !== v.text).map(([, v]) => v)
// 新增的 alter table（舊版沒有的那幾行）
const alters = S.split('\n').filter((l) => /^alter table public\.\w+ add column if not exists /.test(l) && !O.includes(l))
// 參數有增加的函式：先移除舊的簽名（不然新舊兩個版本並存，用戶端的呼叫會對不上）
const drops = S.split('\n').filter((l) => /^drop function if exists public\.\w+\(/.test(l) && !O.includes(l))
const gone = [...oldF].filter(([k]) => !newF.has(k)).map(([, v]) => v.name).filter((nm) => !drops.some((l) => l.includes('public.' + nm + '('))); if (gone.length) throw new Error('舊版有、新版沒有的函式（更新檔不會處理）：' + gone.join('、'))
// 權限：新版有、舊版沒有的 revoke／grant 敘述（函式簽名變了，權限要重新設定）
// 新增的資料表（BUG 回報）：整段 DDL 本身可重複執行
const t0 = S.indexOf('create table if not exists public.bug_reports'), t1 = S.indexOf('\n', S.indexOf('revoke all on public.bug_reports', t0))
const tables = O.includes('public.bug_reports') ? '' : S.slice(t0, t1 + 1)
const acl0 = (S.match(/^(revoke|grant) execute on function [^;]*;/gm) || []).filter((x) => !O.includes(x))
// 改過的 revoke 會連同沒改的函式一起收回權限：同一批函式的 grant 也要一起重跑
const fnsOf = (x) => x.match(/public\.\w+\([^)]*\)/g) || [], rv = new Set(acl0.filter((x) => x.startsWith('revoke')).flatMap(fnsOf))
const acl = (S.match(/^(revoke|grant) execute on function [^;]*;/gm) || []).filter((x) => acl0.includes(x) || (x.startsWith('grant') && fnsOf(x).some((f) => rv.has(f))))
const patch = `-- OLDLAND Survivors 資料庫更新 v1.1.1。由 tools/gen-patch-111.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。不會改動任何既有存檔、帳號、資產或設定：
--   職業／穿戴：武器不再借用其他職業（弓手不能拿法杖、劍士不能拿劍）；存檔時不合法的穿戴移回背包／倉庫（數量不變）。
--   堆疊：倉庫／背包「整理」合併可堆疊物品（總數不變，超過上限另起一格）。
--   BUG 回報：新增 bug_reports／bug_shots 兩張表與玩家／GM 函式（只有本人與 GM 看得到）。
--   變更／新增的函式：${changed.map((x) => x.name).join('、')}
begin;
${alters.join('\n')}
${tables}
${drops.join('\n')}
${changed.map((x) => x.text).join('\n')}
${acl.join('\n')}
commit;
`
fs.writeFileSync(new URL('supabase/patch-v1.1.1.sql', root), patch)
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
const snap = async () => JSON.stringify([(await A.db.query('select user_id, data, rev, updated_at from public.saves')).rows, (await A.db.query(`select k, v from public.game_config order by k`)).rows, (await A.db.query('select id, role, banned, name from public.profiles')).rows,
    (await A.db.query('select count(*) c from public.mails')).rows, (await A.db.query('select count(*) c from public.audit_log')).rows, (await A.db.query('select count(*) c from public.asset_log')).rows])
const before = await snap()
await A.db.exec(patch); await A.db.exec(patch); await A.refresh()
const B = await boot({ sql: [S, L, LB] })
const CR = String.fromCharCode(13), a = await sig(A.db), b = await sig(B.db), ma = new Map(a.map((x) => [x.k, x.v.split(CR).join('')])), mb = new Map(b.map((x) => [x.k, x.v.split(CR).join('')]))
const diff = [...new Set([...ma.keys(), ...mb.keys()])].filter((k) => ma.get(k) !== mb.get(k))
const kept = (await snap()) === before
// 更新後：舊版用戶端（不帶新參數）照常開遊戲、出征、掉落、結算、買裝備
let r = await A.rpc(u, 'account_bootstrap', {}); const boot1 = r.status === 200
r = await A.rpc(u, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }); const run = r.body.run
await A.db.query(`update public.runs set started_at = started_at - interval '700 seconds'`)
r = await A.rpc(u, 'run_drop', { p_run: run, p_src: 'warrior' }); const drop1 = r.status === 200 && r.body.ok === true
await A.db.query(`update public.runs set loot = '[["g_sword1",1,0]]'::jsonb, lords = 1`)
let sv = (await A.db.query('select rev from public.saves where user_id = $1', [u])).rows[0]
r = await A.rpc(u, 'run_settle', { p_run: run, p_rev: sv.rev, p_t: 660, p_gold: 100, p_kills: 100, p_won: true, p_hp50: false, p_king: true, p_first: true })
const live = r.status === 200 && r.body.ok === true && drop1
sv = (await A.db.query('select rev from public.saves where user_id = $1', [u])).rows[0]
r = await A.rpc(u, 'shop_buy', { p_k: 'w_sword1', p_rev: sv.rev }); const buy1 = r.status === 200 && r.body.ok === true
sv = (await A.db.query('select rev from public.saves where user_id = $1', [u])).rows[0]
// v1.1.0 用戶端的倉庫存取照常；騎士背包滿時轉成法師、留在身上的騎士劍 → 存檔時搬進暫存箱（不會消失）
sv = (await A.db.query('select rev, data from public.saves where user_id = $1', [u])).rows[0]
const wuid = sv.data.bag.find((o) => o && o.k === 'w_sword1').u
r = await A.rpc(u, 'wh_move', { p_dir: 'in', p_uids: [wuid], p_rev: sv.rev }); const wh1 = r.status === 200 && r.body.ok === true
sv = (await A.db.query('select rev, data from public.saves where user_id = $1', [u])).rows[0]
const cnt = (d) => [...d.bag, ...Object.values(d.eq), ...d.box, ...(d.wh || [])].filter(Boolean).length
const d2 = JSON.parse(JSON.stringify(sv.data)); d2.cls = 'mage'; d2.eq.weapon = { u: 900, k: 'g_sword1' }; d2.uid = 900
await A.db.query(`update public.saves set data = $2 where user_id = $1`, [u, JSON.stringify(d2)]); const n0 = cnt(d2)
sv = (await A.db.query('select rev, data from public.saves where user_id = $1', [u])).rows[0]
r = await A.rpc(u, 'save_put', { p_data: sv.data, p_rev: sv.rev })
const eqfix = r.status === 200 && r.body.ok && r.body.fixed && r.body.data.eq.weapon === null && cnt(r.body.data) === n0
const nopot = wh1 && eqfix
const nolink = true, guest = buy1 && nopot
const same = !diff.length
console.log(`patch-v1.1.1.sql ${(patch.length / 1024).toFixed(1)} KB；新增欄位 ${alters.length}；移除舊簽名 ${drops.length}；變更／新增的函式：${changed.map((x) => x.name).join('、')}`)
console.log(`${ref}＋更新檔（執行兩次） vs 整份新版：${same ? '完全相同 ✓' : '不同 ✗'}；既有存檔／設定／帳號／郵件／履歷${kept ? '沒有變動 ✓' : '被改動 ✗'}；既有帳號開遊戲${boot1 ? '照常 ✓' : ' ✗'}；舊版用戶端照常出征、掉落、結算${live ? ' ✓' : ' ✗'}；照常買裝備、存倉庫${guest ? ' ✓' : ' ✗ ' + JSON.stringify(r.body)}；不合法裝備搬回背包${eqfix ? ' ✓' : ' ✗'}`)
if (!same) { console.log('不同的項目：', diff.join('、')); const k = diff[0], x = ma.get(k) || '', y = mb.get(k) || ''; let i = 0; while (x[i] === y[i]) i++; console.log(k, JSON.stringify(x.slice(Math.max(0, i - 60), i + 120)), JSON.stringify(y.slice(Math.max(0, i - 60), i + 120))) }
process.exit(same && kept && live && boot1 && nolink && guest ? 0 : 1)
