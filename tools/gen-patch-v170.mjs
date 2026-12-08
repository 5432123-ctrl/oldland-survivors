// 資料庫更新檔：v1.7.0 傳奇降臨（runs.cv 用戶端版本、game_config 'awaken' 的 gm_v、廣播帶觸發情境、舊版用戶端不能被指定）
//   node tools/gen-patch-v170.mjs [線上目前的版本 commit=HEAD]  →  supabase/patch-v1.7.0.sql、supabase/patch-v1.7.0-rollback.sql、supabase/patch-v1.7.0-open.sql
// PGlite 演練：線上版本＋更新檔（兩次）＝ 整份新版 schema.sql，既有存檔、信件、帳號、場次不變；還原檔（兩次）回到線上版本（runs.cv 與設定的 gm_v 保留）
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
if (changed.slice().sort().join() !== 'gm_legend_list,gm_legend_set,legend_fire,run_start' || added.length || removed.length) throw new Error(`函式變動和預期不同：新增 ${added} 變更 ${changed} 刪除 ${removed}`)
if (L !== OL) throw new Error('loot.sql 不應該變動')
const ddl = S.split('\n').filter((l) => /^alter table public\.runs add column if not exists cv |^update public\.game_config set v = v \|\| '\{"gm_v"/.test(l)); if (ddl.length !== 2) throw new Error('找不到 cv／gm_v 的語句')
const sec = ddl.join('\n')
const patch = `-- OLDLAND Survivors 資料庫更新：v1.7.0 傳奇降臨。由 tools/gen-patch-v170.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。前提：patch-v1.7.0.sql 已執行。
-- runs 多一欄 cv（之後開始的場次記錄用戶端版本）；game_config 'awaken' 加上 gm_v = 119（還沒更新的舊版用戶端不能被指定）；
-- gm_legend_list 回報 old、gm_legend_set 對舊版用戶端回 old；legend_fire 的廣播多帶觸發情境 m（now｜fate）。
-- 不改任何存檔、信件、既有場次或開關；正式站的 GM 指定開關由 patch-v1.7.0-open.sql 另外開啟。回退：執行 supabase/patch-v1.7.0-rollback.sql。
begin;
${sec}

${changed.map((k) => newF.get(k)).join('\n\n')}
commit;
`
const rollback = `-- OLDLAND Survivors 資料庫還原：v1.7.0 的函式改回前一版。由 tools/gen-patch-v170.mjs 產生，請勿手動修改。可重複執行。
-- runs.cv 與 game_config 'awaken' 的 gm_v 保留：沒有函式會再讀它們。正式站的 gm 開關不在這裡還原（要關閉：把 gm.prod 改回 off）。
begin;
${changed.map((k) => oldF.get(k)).join('\n\n')}
commit;
`
const open = `-- OLDLAND Survivors：v1.7.0 傳奇降臨正式開放（經營者 2026-12-08 指示）。由 tools/gen-patch-v170.mjs 產生。可重複執行。前提：patch-v1.7.0.sql 已執行。
-- 正式站開放 GM 指定傳奇事件（gm.prod = on）。自然絕境覺醒維持關閉（on.prod = off 不動）。不改任何其他設定與資料。
begin;
select set_config('ol.reason', 'v1.7.0 傳奇降臨正式發布：正式站開放 GM 指定傳奇事件（經營者指示）；自然絕境覺醒維持關閉', true);
update public.game_config set v = jsonb_set(v, '{gm,prod}', '"on"'::jsonb) where k = 'awaken' and v -> 'gm' ->> 'prod' is distinct from 'on';
commit;
`
fs.writeFileSync(new URL('supabase/patch-v1.7.0-open.sql', root), open)
fs.writeFileSync(new URL('supabase/patch-v1.7.0.sql', root), patch)
fs.writeFileSync(new URL('supabase/patch-v1.7.0-rollback.sql', root), rollback)
const CR = String.fromCharCode(13)
const sig = async (db) => new Map([...(await db.query(`select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' k, pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '') v from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f' order by 1`)).rows,
    ...(await db.query(`select 'cfg:' || k k, case when k = 'spec' then 'random' else v::text end v from public.game_config order by k`)).rows,
    ...(await db.query(`select 'col:' || table_name || '.' || column_name k, data_type || coalesce(column_default, '') v from information_schema.columns where table_schema = 'public' order by 1`)).rows,
    ...(await db.query(`select 'acl:' || c.relname k, coalesce(c.relacl::text, '') || c.relrowsecurity v from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' order by 1`)).rows,
    ...(await db.query(`select 'idx:' || indexname k, indexdef v from pg_indexes where schemaname = 'public' order by 1`)).rows].map((x) => [x.k, String(x.v).split(CR).join('').replace(/\{([^{}]*=[^{}]*)\}/g, (m, g) => '{' + g.split(',').sort().join(',') + '}')]))
const diff = (a, b) => [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k))
const seed = async (A) => {
    const u = await A.user('p@example.com'); await A.rpc(u, 'account_bootstrap', {})
    await A.rpc(u, 'save_put', { p_data: { gold: 77, cls: 'knight', bag: Array(48).fill(null), eq: {} }, p_rev: 0 })
    await A.db.query(`insert into public.mails (user_id, sender, title, body, items) values ($1, 'GM', '補償', '', '[{"k":"gold","n":5}]')`, [u])
    const run = (await A.rpc(u, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' })).body.run
    return { u, run }
}
const snap = async (A) => JSON.stringify([(await A.db.query('select user_id, data, rev, updated_at from public.saves order by user_id')).rows,
    (await A.db.query('select id, user_id, sender, title, body, items, created_at, read_at, claimed_at, deleted_at from public.mails order by id')).rows,
    (await A.db.query('select id, role, banned, name from public.profiles order by id')).rows,
    (await A.db.query('select id, user_id, dungeon, diff, started_at, loot, stones, elites, kings, lords, settled_at, outcome from public.runs order by id')).rows])
const A = await boot({ sql: [O, OL] }), { u, run } = await seed(A), s0 = await snap(A), sigOld = await sig(A.db)
await A.db.exec(patch); await A.db.exec(patch); await A.refresh()
const B = await boot({ sql: [S, L] }), d1 = diff(await sig(A.db), await sig(B.db)), k1 = (await snap(A)) === s0
const g = await A.user('g@example.com'); await A.rpc(g, 'account_bootstrap', {}); await A.db.query("update public.profiles set role = 'gm' where id = $1", [g])
const pr0 = (await A.rpc(g, 'gm_legend_set', { p_run: run, p_form: 'dk', p_secs: 90, p_mode: 'now', p_bc: true }, 'prod.119.1')).body // 開放前：off
await A.db.exec(open); await A.db.exec(open); await A.refresh()
const cfgA = (await A.db.query("select v from public.game_config where k = 'awaken'")).rows[0].v
const run9 = (await A.rpc(u, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }, 'prod.119.1')).body.run, run5 = run // run：更新前開始的場次（沒有 env／cv）
const u2 = await A.user('q@example.com'); await A.rpc(u2, 'account_bootstrap', {}); await A.rpc(u2, 'save_put', { p_data: { gold: 1, cls: 'knight', bag: Array(48).fill(null), eq: {} }, p_rev: 0 })
const runOld = (await A.rpc(u2, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }, 'prod.115.1')).body.run
const pOld = (await A.rpc(g, 'gm_legend_set', { p_run: runOld, p_form: 'dk', p_secs: 90, p_mode: 'now', p_bc: true }, 'prod.119.1')).body
const pNew = (await A.rpc(g, 'gm_legend_set', { p_run: run9, p_form: 'dk', p_secs: 90, p_mode: 'now', p_bc: true }, 'prod.119.1')).body
const pPre = (await A.rpc(g, 'gm_legend_set', { p_run: run5, p_form: 'dk', p_secs: 90, p_mode: 'now', p_bc: true }, 'prod.119.1')).body
const pr = [pr0, pOld, pNew, pPre, cfgA.gm, cfgA.on], pt = {}
await A.db.query('delete from public.legend_events where true'); await A.db.query("delete from public.audit_log where action like 'legend%'"); await A.db.query('delete from public.runs where id = any($1)', [[run9, runOld]]); await A.db.query('delete from public.saves where user_id = $1', [u2]); await A.db.query('delete from public.profiles where id = any($1)', [[g, u2]])
const off = pr0.reason === 'off' && pOld.reason === 'old' && pNew.ok === true && pPre.reason === 'old' && cfgA.gm.prod === 'on' && cfgA.on.prod === 'off' && (await snap(A)) === s0
const old = (await A.rpc(u, 'run_drop', { p_run: run, p_src: 'elite' }, 'prod.115.1')).body, oldOk = old && old.reason !== 'void' // 一般場次照舊
await A.db.exec(rollback); await A.db.exec(rollback); await A.refresh()
const keep = /^col:runs\.cv$|^cfg:awaken$/
const d2 = diff(await sig(A.db), sigOld).filter((k) => !keep.test(k))
console.log(`patch-v1.7.0.sql ${(patch.length / 1024).toFixed(1)} KB；變更 ${changed}`)
console.log(`1. ${ref}＋更新檔（兩次） vs 新版 schema：${d1.length ? '不同 ✗ ' + d1.join('、') : '完全相同 ✓'}；資料${k1 ? '沒變 ✓' : '被改動 ✗'}；正式站玩家呼叫 → ${off ? '開放前 off、開放後：舊版用戶端 old、新版可指定、更新前開始的場次 old；gm.prod = on、自然覺醒 on.prod = off；資料沒變 ✓' : '異常 ✗ ' + JSON.stringify([pr, pt])}；一般場次掉落判定${oldOk ? '照舊 ✓' : '異常 ✗ ' + JSON.stringify(old)}`)
console.log(`2. 還原檔（兩次） vs ${ref}：${d2.length ? '不同 ✗ ' + d2.join('、') : '完全相同 ✓（runs.cv 與設定保留）'}`)
process.exit(!d1.length && !d2.length && k1 && off && oldOk ? 0 : 1)
