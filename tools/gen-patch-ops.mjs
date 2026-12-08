// 營運管理中心（GM 營運管理優化）資料庫更新檔
//   node tools/gen-patch-ops.mjs [線上目前的版本 commit=7f4e538]  →  supabase/patch-ops.sql、supabase/patch-ops-rollback.sql
// 線上目前的版本 = v1.5.0（commit 7f4e538 的 schema.sql）。內容：
//   1. 新增：營運狀態 game_config 'ops'、ops_events、config_log（＋觸發器）、play_day、runs.outcome／play_s、stalls.sink、audit_log 索引、營運函式（gm_ops_* 等）
//   2. 變更：受管制的玩家操作先經過 _ops_gate；run_settle 多 p_end；tester_supply 只限 Beta＋冷卻；正式站 GM／測試員不能在玩家市場開攤或購買；
//      GM 供應攤位全額回收；_asset_scan 拆成 _asset_check（唯讀）／_asset_scan（記錄）／_asset_prune（清理）；gm_econ 不再寫快照（gm_econ_snap）
// 不改存檔、信件、帳號、攤位、經濟數值（掉寶、價格、手續費、租金都不動）。
// PGlite 演練：
//   1. 線上版本＋玩家與 GM 的資料（營業中的 GM 一般攤位）＋更新檔（兩次）＝ 整份新版 schema.sql；資料不變；舊版用戶端的呼叫照常可用
//   2. 還原檔（兩次）＝ 線上版本的函式與權限（新資料表保留，不刪資料）
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const root = new URL('..', import.meta.url), ref = process.argv[2] || '7f4e538'
const read = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
const show = (f) => execSync(`git show ${ref}:${f}`, { encoding: 'utf8', cwd: root, maxBuffer: 1 << 26 }).replace(/\r\n/g, '\n')
const S = read('supabase/schema.sql'), L = read('supabase/loot.sql'), O = show('supabase/schema.sql'), OL = show('supabase/loot.sql')
if (L !== OL) throw new Error('loot.sql 也變了，這個更新檔不處理')
const MARK = '-- ═══════════════════════════ 營運管理中心'
const iOps = S.indexOf(MARK)
if (iOps < 0 || O.includes(MARK)) throw new Error('找不到營運管理中心段落（或線上版本已經有了）')
const fns = (src) => { const m = new Map(), re = /^create or replace function public\.(\w+)\(/gm; let x
    while ((x = re.exec(src))) { const e = src.indexOf('$$;', src.indexOf('$$', x.index) + 2); m.set(x[1], src.slice(x.index, e + 3)) }
    return m }
const oldF = fns(O), newF = fns(S), opsF = fns(S.slice(iOps))
const changed = [...newF.keys()].filter((k) => oldF.has(k) && oldF.get(k) !== newF.get(k))
const added = [...newF.keys()].filter((k) => !oldF.has(k)), removed = [...oldF.keys()].filter((k) => !newF.has(k))
if (removed.length) throw new Error('有函式被刪除：' + removed)
const addedOut = added.filter((k) => !opsF.has(k)) // 新增但不在營運段落（_asset_check、_asset_prune、gm_econ_snap）
// 權限：兩段 revoke／grant（場次結算、資產監控）照新版整段重下
const stmt = (src, head, tail) => { const i = src.indexOf(head); if (i < 0) throw new Error('找不到 ' + head); const e = src.indexOf(tail, i); return src.slice(i, e + tail.length) }
const g1 = (s) => stmt(s, 'revoke execute on function public._cfg(), public._at(jsonb, integer)', 'public.tester_supply(integer) to authenticated;')
const g2 = (s) => stmt(s, 'revoke execute on function public._alog(uuid, jsonb), public._econ(uuid, jsonb)', 'public.gm_recall_return(bigint, bigint[]) to authenticated;')
const OLD_SETTLE = 'public.run_settle(uuid, integer, integer, integer, integer, boolean, boolean, boolean, boolean, jsonb, jsonb)'
const NEW_SETTLE = 'public.run_settle(uuid, integer, integer, integer, integer, boolean, boolean, boolean, boolean, jsonb, jsonb, text)'
// 營運段落拆成「資料表／設定」與「函式＋權限」：資料表先建，函式之後
const opsSrc = S.slice(iOps)
const opsFnStart = opsSrc.search(/^create or replace function public\./m)
const opsHead = opsSrc.slice(0, opsFnStart), opsTail = opsSrc.slice(opsFnStart)
// 每個 delete／update 都要有 where（正式服有 pg_safeupdate）
const body = [opsHead, opsTail, ...changed.map((k) => newF.get(k)), ...addedOut.map((k) => newF.get(k))].join('\n')
for (const m of body.matchAll(/\b(delete\s+from|update)\s+public\.(\w+)[^;]*?;/gis)) {
    if (!/\bwhere\b/i.test(m[0])) throw new Error('沒有 where 的 ' + m[1] + '：' + m[0].slice(0, 120))
}
const patch = `-- OLDLAND Survivors 資料庫更新：營運管理中心（GM 營運管理優化）。由 tools/gen-patch-ops.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。前提：v1.5.0（commit ${ref}）。
-- 新增：營運狀態（正常／局部暫停／全服緊急維護，伺服器強制執行）、營運事件與通知佇列、設定變更紀錄、每日遊玩摘要、場次結束方式、GM 供應攤位全額回收、營運總覽與事件中心等 GM 函式。
-- 變更（${changed.length}）：${changed.join('、')}
-- 新增函式（${added.length}）：${added.join('、')}
-- 舊版用戶端：run_settle 多一個有預設值的 p_end，舊的呼叫照樣對應；其他玩家函式的參數不變。
-- 不改存檔、信件、帳號、攤位；不改掉寶、價格、手續費、租金等經濟數值。營運狀態預設正常（不暫停任何功能）。
-- 回退：執行 supabase/patch-ops-rollback.sql（函式與權限回到 v1.5.0；新資料表與欄位保留，不刪資料）。
begin;
${opsHead}
drop function if exists ${OLD_SETTLE};
${changed.map((k) => newF.get(k)).join('\n\n')}

${addedOut.map((k) => newF.get(k)).join('\n\n')}

${opsTail}

${g1(S)}

${g2(S)}
commit;
`
const dropNew = added.map((k) => { const sigs = [...S.matchAll(new RegExp(`^create or replace function public\\.${k}\\(`, 'gm'))]; return k }).filter(Boolean)
const rollback = `-- OLDLAND Survivors：營運管理中心退回 v1.5.0。由 tools/gen-patch-ops.mjs 產生，請勿手動修改。可重複執行。
-- 函式與權限回到 v1.5.0（受管制操作不再檢查營運狀態、tester_supply 回到舊規則、GM 供應攤位改回一般攤位的結算方式）。
-- 新資料表（ops_events、config_log、play_day）與新欄位（runs.outcome／play_s、stalls.sink）保留不刪；設定變更觸發器移除。
-- 注意：若已把某個 GM 攤位轉成供應攤（stalls.sink = true），退回後它會照一般攤位寄所得信。
begin;
drop trigger if exists game_config_log on public.game_config;
${dropNew.map((k) => `do $x$ declare f record; begin for f in select p.oid::regprocedure s from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = '${k}' loop execute 'drop function ' || f.s; end loop; end $x$;`).join('\n')}
drop function if exists ${NEW_SETTLE};
${changed.map((k) => oldF.get(k)).join('\n\n')}

${g1(O)}

${g2(O)}
commit;
`
fs.writeFileSync(new URL('supabase/patch-ops.sql', root), patch)
fs.writeFileSync(new URL('supabase/patch-ops-rollback.sql', root), rollback)

const CR = String.fromCharCode(13)
const sig = async (db) => new Map([...(await db.query(`select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' k, pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '') v from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f' order by 1`)).rows,
    ...(await db.query(`select 'cfg:' || k k, case when k = 'spec' then 'random' else v::text end v from public.game_config order by k`)).rows,
    ...(await db.query(`select 'col:' || table_name || '.' || column_name k, data_type || coalesce(column_default, '') || is_nullable v from information_schema.columns where table_schema = 'public' order by 1`)).rows,
    ...(await db.query(`select 'idx:' || indexname k, indexdef v from pg_indexes where schemaname = 'public' order by 1`)).rows,
    ...(await db.query(`select 'con:' || conname k, pg_get_constraintdef(c.oid) v from pg_constraint c join pg_namespace n on n.oid = c.connamespace where n.nspname = 'public' order by 1`)).rows,
    ...(await db.query(`select 'trg:' || tgname k, pg_get_triggerdef(t.oid) v from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and not t.tgisinternal order by 1`)).rows,
    ...(await db.query(`select 'rls:' || c.relname k, c.relrowsecurity::text || coalesce(c.relacl::text, '') v from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' order by 1`)).rows].map((x) => [x.k, String(x.v).split(CR).join('').replace(/\{([^{}]*=[^{}]*)\}$/, (m, g) => '{' + g.split(',').sort().join(',') + '}')]))
const diff = (a, b) => [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k))
const P1 = 'prod.110.0'
const mk = async (A, email, name, gold, bag, role = 'player') => {
    const u = await A.user(email); await A.rpc(u, 'account_bootstrap', {})
    const b = Array(48).fill(null); bag.forEach((o, i) => { b[i] = o })
    await A.rpc(u, 'save_put', { p_data: { ep: 1, gold, bag: b, eq: {}, box: [], wh: [], uid: 50, gift: {}, meta: {}, name }, p_rev: 0 })
    await A.db.query(`update public.profiles set role = $3, name = $2 where id = $1`, [u, name, role]); return u
}
const rev = async (A, u) => (await A.db.query('select rev from public.saves where user_id = $1', [u])).rows[0].rev
const snap = async (A) => JSON.stringify([(await A.db.query('select id, user_id, sender, title, body, items, kind, created_at, read_at, claimed_at, deleted_at, expires_at from public.mails order by id')).rows,
    (await A.db.query('select id, role, banned, name from public.profiles order by id')).rows, (await A.db.query(`select k, v from public.game_config where k <> 'spec' and k <> 'ops' order by k`)).rows,
    (await A.db.query('select id, user_id, name, x, y, tint, rent, left_n, expires_at, closed_at, kind from public.stalls order by id')).rows,
    (await A.db.query('select id, stall_id, k, u, price, state from public.stall_items order by id')).rows,
    (await A.db.query('select user_id, rev, data from public.saves order by user_id')).rows])

// ── 1. 線上版本＋GM 一般攤位（模擬 #9）＋玩家 → 更新檔兩次
const A = await boot({ sql: [O, OL] })
const gm = await mk(A, 'gm@example.com', '演練GM', 20000, [{ k: 'c_blade3', u: 5 }, { k: 'g_bow3', u: 6 }], 'gm')
const buy = await mk(A, 'b@example.com', '演練買家', 200000, [])
const op = (await A.rpc(gm, 'stall_open', { p_name: '紫武小舖', p_x: 1104, p_y: 872, p_tint: 4, p_items: [{ u: 5, price: 50000 }, { u: 6, price: 50000 }], p_rev: await rev(A, gm) }, P1)).body
const s0 = await snap(A)
await A.db.exec(patch); await A.db.exec(patch); await A.refresh()
const B = await boot({ sql: [S, L] })
const d1 = diff(await sig(A.db), await sig(B.db)), k1 = (await snap(A)) === s0
const ops = (await A.db.query(`select v from public.game_config where k = 'ops'`)).rows[0]?.v
// 舊版用戶端（不帶 p_end、不帶站別）照常結算；GM 的一般攤位照常成交（未轉換前：所得照舊寄信）
const dg = (await A.db.query(`select v from public.game_config where k = 'loot'`)).rows[0].v
const D0 = Object.keys(dg.dg || {})[0]
await A.db.query(`insert into public.run_firsts (user_id, dungeon, diff) select $1, k, 0 from jsonb_object_keys($2::jsonb) k on conflict do nothing`, [buy, JSON.stringify(dg.dg || {})]).catch(() => {})
const rs = (await A.rpc(buy, 'run_start', { p_dungeon: D0, p_diff: 0, p_cls: 'mage' })).body
const st = rs.ok ? (await A.rpc(buy, 'run_settle', { p_run: rs.run, p_rev: await rev(A, buy), p_t: 30, p_gold: 1, p_kills: 1, p_won: false, p_hp50: false, p_king: false, p_first: false })).body : rs
const v = (await A.rpc(buy, 'stall_view', { p_id: op.stall }, P1)).body
const by = v.ok ? (await A.rpc(buy, 'stall_buy', { p_item: v.items[0].id, p_price: 50000, p_rev: await rev(A, buy) }, P1)).body : v
const ml = (await A.db.query(`select count(*)::int n from public.mails where user_id = $1 and claimed_at is null and deleted_at is null`, [gm])).rows[0].n
// ── 2. 還原檔兩次 → 線上版本的函式與權限
await A.db.exec(rollback); await A.db.exec(rollback); await A.refresh()
const C = await boot({ sql: [O, OL] })
const d2 = diff(await sig(A.db), await sig(C.db)).filter((k) => k !== 'cfg:ops' && (!/^(col|idx|rls|con):/.test(k) || !/ops_events|config_log|play_day|runs\.outcome|runs\.play_s|stalls\.sink|runs_open|audit_log_action|audit_log_target|audit_log_act|audit_log_tg|stalls_sink/.test(k)))
const by2 = v.ok ? (await A.rpc(buy, 'stall_buy', { p_item: v.items[1].id, p_price: 50000, p_rev: await rev(A, buy) }, P1)).body : v
const R = (c, m, x) => console.log((c ? '✓ ' : '✗ ') + m, c ? '' : JSON.stringify(x ?? '').slice(0, 600))
R(op.ok, '演練前：GM 在線上版本開了一般攤位（模擬 #9）', op)
R(d1.length === 0, '線上版本＋更新檔（兩次）＝ 新版 schema.sql（函式、設定、欄位、索引、觸發器、權限）', d1)
R(k1, '存檔、信件、帳號、攤位、商品、經濟設定都沒變')
R(ops && ops.prod.mode === 'normal' && ops.prod.pause.length === 0, '營運狀態預設正常，沒有暫停任何功能', ops)
R(st.ok, '舊版用戶端（不帶結束方式與站別）照常結算', st)
R(by.ok && ml === 1, '更新後未轉換的 GM 一般攤位照常成交，所得照舊寄信（轉換要另外由 GM 執行）', [by, ml])
R(d2.length === 0, '還原檔（兩次）＝ 線上版本的函式、權限、觸發器（新資料表、欄位與營運狀態設定保留）', d2)
R(by2.ok, '還原後攤位照常成交', by2)
console.log('changed', changed.length, changed.join(','))
console.log('added', added.length, added.join(','))
console.log('patch', Buffer.byteLength(patch), 'bytes；rollback', Buffer.byteLength(rollback), 'bytes')
process.exit(0)
