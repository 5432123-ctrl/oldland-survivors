// 資料庫更新檔：任務（新手冒險引導的一次性獎勵 quest_claim、quest_log、game_config 'quest'）
//   node tools/gen-patch-quest.mjs [線上目前的版本 commit=HEAD]  →  supabase/patch-quest.sql、supabase/patch-quest-rollback.sql
// PGlite 演練：
//   1. 線上版本＋更新檔（執行兩次）＝ 整份新版 schema.sql，既有存檔、信件、帳號一個位元組都不變；更新後正式站領不到（on.prod = off）
//   2. 線上版本＋更新檔＋還原檔（執行兩次）＝ 線上版本（quest_log 資料表與設定保留，沒有函式會用到）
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
if (changed.slice().sort().join() !== '_recall_match,gm_assets' || added.slice().sort().join() !== '_quest_on,quest_claim,quest_skip' || removed.length) throw new Error(`函式變動和預期不同：新增 ${added} 變更 ${changed} 刪除 ${removed}`)
const at = S.indexOf('-- ───────────────────────── 任務（新手冒險引導')
if (at < 0 || !O.startsWith(S.slice(0, 2000)) ) throw new Error('找不到任務段落')
const sec = S.slice(at).trimEnd()
const patch = `-- OLDLAND Survivors 資料庫更新：任務（新手冒險引導）。由 tools/gen-patch-quest.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。
-- 新增 quest_log 資料表、game_config 'quest'（正式站 off、Beta 只開放測試玩家）、quest_claim（一次性任務獎勵）、quest_skip（跳過的永久紀錄）；
-- 第二版（2026-12-08）：新手教學改為一次性——既有帳號不補發（since）、跳過後不能再領。已經套用過第一版的資料庫直接再執行這一份。
-- _recall_match／gm_assets 的資產來源清單加入 quest。不改任何存檔、信件或既有設定；正式站玩家在經營者開放前完全不受影響。
-- 回退：執行 supabase/patch-quest-rollback.sql。
begin;
${changed.map((k) => newF.get(k)).join('\n\n')}

${sec}
commit;
`
const rollback = `-- OLDLAND Survivors 資料庫還原：移除任務獎勵函式。由 tools/gen-patch-quest.mjs 產生，請勿手動修改。可重複執行。
-- quest_log（已領取的紀錄）與 game_config 'quest' 保留：沒有函式會再讀它們；已發出去的獎勵留在玩家身上。
begin;
${changed.map((k) => oldF.get(k)).join('\n\n')}

drop function if exists public.quest_claim(text, integer);
drop function if exists public.quest_skip();
drop function if exists public._quest_on(text, jsonb);
commit;
`
fs.writeFileSync(new URL('supabase/patch-quest.sql', root), patch)
fs.writeFileSync(new URL('supabase/patch-quest-rollback.sql', root), rollback)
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
    return u
}
const snap = async (A) => JSON.stringify([(await A.db.query('select user_id, data, rev, updated_at from public.saves order by user_id')).rows,
    (await A.db.query('select id, user_id, sender, title, body, items, created_at, read_at, claimed_at, deleted_at from public.mails order by id')).rows,
    (await A.db.query('select id, role, banned, name from public.profiles order by id')).rows])
const A = await boot({ sql: [O, OL] }), u = await seed(A), s0 = await snap(A), sigOld = await sig(A.db)
await A.db.exec(patch); await A.db.exec(patch); await A.refresh()
const B = await boot({ sql: [S, L] }), d1 = diff(await sig(A.db), await sig(B.db)), k1 = (await snap(A)) === s0
const pr = (await A.rpc(u, 'quest_claim', { p_q: 'nb1', p_rev: 1 }, 'prod.112.1')).body, off = pr && pr.ok === false && pr.reason === 'off' && (await snap(A)) === s0
await A.db.exec(rollback); await A.db.exec(rollback); await A.refresh()
const keep = /^col:quest_log\.|^idx:quest_log|^acl:quest_log$|^cfg:quest$/
const d2 = diff(await sig(A.db), sigOld).filter((k) => !keep.test(k)), k2 = (await snap(A)) === s0
console.log(`patch-quest.sql ${(patch.length / 1024).toFixed(1)} KB；新增 ${added}；變更 ${changed}`)
console.log(`1. ${ref}＋更新檔（兩次） vs 新版 schema：${d1.length ? '不同 ✗ ' + d1.join('、') : '完全相同 ✓'}；資料${k1 ? '沒變 ✓' : '被改動 ✗'}；正式站一般玩家呼叫 → ${off ? 'off、存檔沒變 ✓' : '異常 ✗ ' + JSON.stringify(pr)}`)
console.log(`2. 還原檔（兩次） vs ${ref}：${d2.length ? '不同 ✗ ' + d2.join('、') : '完全相同 ✓（quest_log 與設定保留）'}；資料${k2 ? '沒變 ✓' : '被改動 ✗'}`)
process.exit(!d1.length && !d2.length && k1 && k2 && off ? 0 : 1)
