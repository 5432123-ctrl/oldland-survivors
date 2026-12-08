// 資料庫更新檔：變身・絕境覺醒（awaken_roll／awaken_claim／awaken_test／awaken_live、awaken_state、awaken_log、runs.is_test、game_config 'awaken'）
//   node tools/gen-patch-awaken.mjs [線上目前的版本 commit=HEAD]  →  supabase/patch-awaken.sql、supabase/patch-awaken-rollback.sql
// PGlite 演練：
//   1. 線上版本＋更新檔（執行兩次）＝ 整份新版 schema.sql，既有存檔、信件、帳號、場次一個位元組都不變；更新後正式站呼叫一律 off
//   2. 線上版本＋更新檔＋還原檔（執行兩次）＝ 線上版本（awaken_* 資料表、runs.is_test 欄位與設定保留，沒有函式會用到）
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
if (changed.slice().sort().join() !== 'run_claim,run_drop,run_settle' || added.slice().sort().join() !== '_aw_cfg,_aw_on,_aw_today,awaken_claim,awaken_live,awaken_roll,awaken_test' || removed.length) throw new Error(`函式變動和預期不同：新增 ${added} 變更 ${changed} 刪除 ${removed}`)
if (L !== OL) throw new Error('loot.sql 不應該變動')
const at = S.indexOf('-- ───────────────────────── 變身・絕境覺醒')
if (at < 0 || !O.startsWith(S.slice(0, 2000))) throw new Error('找不到變身段落')
const sec = S.slice(at).trimEnd()
const patch = `-- OLDLAND Survivors 資料庫更新：變身・絕境覺醒。由 tools/gen-patch-awaken.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。
-- 新增 awaken_state／awaken_log 資料表、runs.is_test 欄位（預設 false）、game_config 'awaken'（正式站 off、Beta 只開放測試玩家）、
-- awaken_roll（出征時的資格）、awaken_claim（觸發登記＋全服廣播）、awaken_test（GM＋Beta 的測試場次）、awaken_live（千里魔鏡核對）。
-- run_drop／run_settle／run_claim 各加一個判斷：GM 的測試場次（is_test）不擲掉落、不結算、不補領；一般場次的行為完全不變。
-- 不改任何存檔、信件、場次或既有設定；正式站在經營者開放前完全不受影響（舊版用戶端不會呼叫這些函式）。
-- 回退：執行 supabase/patch-awaken-rollback.sql。
begin;
${sec}

${changed.map((k) => newF.get(k)).join('\n\n')}
commit;
`
const rollback = `-- OLDLAND Survivors 資料庫還原：移除變身・絕境覺醒的函式。由 tools/gen-patch-awaken.mjs 產生，請勿手動修改。可重複執行。
-- awaken_state／awaken_log、runs.is_test 與 game_config 'awaken' 保留：沒有函式會再讀它們。
begin;
${changed.map((k) => oldF.get(k)).join('\n\n')}

drop function if exists public.awaken_roll(uuid);
drop function if exists public.awaken_claim(uuid, integer);
drop function if exists public.awaken_test(uuid);
drop function if exists public.awaken_live();
drop function if exists public._aw_today(text);
drop function if exists public._aw_on(text, jsonb);
drop function if exists public._aw_cfg();
commit;
`
fs.writeFileSync(new URL('supabase/patch-awaken.sql', root), patch)
fs.writeFileSync(new URL('supabase/patch-awaken-rollback.sql', root), rollback)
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
const pr = (await A.rpc(u, 'awaken_roll', { p_run: run }, 'prod.116.1')).body, pt = (await A.rpc(u, 'awaken_test', { p_run: run }, 'prod.116.1')).body
const off = pr && pr.ok === false && pr.reason === 'off' && pt && pt.ok === false && pt.reason === 'role' && (await snap(A)) === s0
const old = (await A.rpc(u, 'run_drop', { p_run: run, p_src: 'elite' }, 'prod.115.1')).body, oldOk = old && old.reason !== 'void' // 一般場次照舊
await A.db.exec(rollback); await A.db.exec(rollback); await A.refresh()
const keep = /^col:awaken_(state|log)\.|^idx:awaken_|^acl:awaken_(state|log)$|^cfg:awaken$|^col:runs\.is_test$/
const d2 = diff(await sig(A.db), sigOld).filter((k) => !keep.test(k))
console.log(`patch-awaken.sql ${(patch.length / 1024).toFixed(1)} KB；新增 ${added}；變更 ${changed}`)
console.log(`1. ${ref}＋更新檔（兩次） vs 新版 schema：${d1.length ? '不同 ✗ ' + d1.join('、') : '完全相同 ✓'}；資料${k1 ? '沒變 ✓' : '被改動 ✗'}；正式站玩家呼叫 → ${off ? 'off／role、資料沒變 ✓' : '異常 ✗ ' + JSON.stringify([pr, pt])}；一般場次掉落判定${oldOk ? '照舊 ✓' : '異常 ✗ ' + JSON.stringify(old)}`)
console.log(`2. 還原檔（兩次） vs ${ref}：${d2.length ? '不同 ✗ ' + d2.join('、') : '完全相同 ✓（awaken_* 資料表、runs.is_test 與設定保留）'}`)
process.exit(!d1.length && !d2.length && k1 && off && oldOk ? 0 : 1)
