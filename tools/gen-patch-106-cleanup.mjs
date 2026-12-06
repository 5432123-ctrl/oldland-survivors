// 產生 v1.0.6 最終版「舊版訪客移植系統退役」的資料庫更新檔，並在 PGlite 演練：
// 「線上目前的版本（預設 4cd4ed7＝已套用的 v1.0.6 移植）＋更新檔（執行兩次）」和「整份新版 schema.sql」的函式、權限、資料表、索引、設定必須完全相同；
// 既有存檔、帳號、設定、郵件、資產履歷一個位元組都不變；每筆移植申請都完整封存到 audit_log（legacy_archive）；更新後照常開遊戲、出征、結算。
// 必須在正式服換成 v1.0.6 最終版用戶端（不再呼叫移植函式）之後才執行。
//   node tools/gen-patch-106-cleanup.mjs [舊版 commit=4cd4ed7] [輸出檔=supabase/patch-v1.0.6-cleanup.sql]
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const root = new URL('..', import.meta.url), ref = process.argv[2] || '4cd4ed7', out = process.argv[3] || 'supabase/patch-v1.0.6-cleanup.sql'
const read = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
const show = (f) => execSync(`git show ${ref}:${f}`, { encoding: 'utf8', cwd: root, maxBuffer: 1 << 26 }).replace(/\r\n/g, '\n')
const has = (f) => fs.existsSync(new URL(f, root)), S = read('supabase/schema.sql'), O = show('supabase/schema.sql'), L = read('supabase/loot.sql'), LB = has('supabase/loot-beta.sql') ? read('supabase/loot-beta.sql') : ''
const fns = (src) => { const m = new Map(), re = /^create or replace function public\.(\w+)\(/gm; let x
    while ((x = re.exec(src))) { const e = src.indexOf('$$;', src.indexOf('$$', x.index) + 2); if (e < 0) throw new Error('找不到結尾 ' + x[1]); let b = e + 3
        for (;;) { const nl = src.indexOf('\n', b + 1), line = src.slice(b + 1, nl < 0 ? src.length : nl); if (/^(revoke|grant) /.test(line)) b = nl; else break }
        m.set(x[1], { name: x[1], text: src.slice(x.index, b) + '\n' }) }
    return m }
const oldF = fns(O), newF = fns(S), changed = [...newF.values()].filter((v) => !oldF.has(v.name) || oldF.get(v.name).text !== v.text)
// 要移除的移植函式（識別參數必須寫明才能 drop）
const DROP = { _legacy_fp: 'jsonb', _legacy_review: 'jsonb', _legacy_blank: 'jsonb', _legacy_slot_ok: 'text, text', _legacy_build: 'jsonb, jsonb, text, integer', _legacy_base: 'uuid, jsonb',
    legacy_submit: 'jsonb', gm_legacy_list: 'text', gm_legacy_get: 'bigint', gm_legacy_decide: 'bigint, boolean, text, text' }
const gone = [...oldF.keys()].filter((k) => !newF.has(k)).sort(), want = Object.keys(DROP).sort()
if (gone.join() !== want.join()) throw new Error('要移除的函式和預期不同：' + gone.join('、'))
const patch = `-- OLDLAND Survivors 資料庫更新：v1.0.6 最終版——舊版訪客移植系統退役。由 tools/gen-patch-106-cleanup.mjs 產生，請勿手動修改。
-- 必須在正式服換成 v1.0.6 最終版用戶端之後，才在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。
--   1. 把 legacy_claims 每一筆申請（含舊存檔原文、審核摘要、核准前存檔與結果）完整封存到 audit_log（action = legacy_archive）。
--   2. 移除移植函式：${want.join('、')}，以及 legacy_claims 資料表。
--   3. account_bootstrap 不再回傳移植申請狀態。
--   不改動任何存檔、帳號、資產、資產履歷（含來源 migrate 的紀錄）或遊戲規則。
--   變更的函式：${changed.map((x) => x.name).join('、')}
begin;
do $a$ begin
    if to_regclass('public.legacy_claims') is not null then
        insert into public.audit_log (actor, action, target, detail, at)
            select null, 'legacy_archive', lc.user_id, to_jsonb(lc), coalesce(lc.decided_at, lc.created_at) from public.legacy_claims lc order by lc.id;
    end if;
end $a$;
${want.map((k) => `drop function if exists public.${k}(${DROP[k]});`).join('\n')}
drop table if exists public.legacy_claims;
${changed.map((x) => x.text).join('\n')}commit;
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
await A.db.query(`insert into public.asset_log (user_id, ev, k, u, q, e) values ($1, 'migrate', 'g_belt3', 1, 3, 5)`, [u])
const g = await A.anon(); const ep = (await A.rpc(g, 'account_bootstrap', {})).body.epoch | 0 || 1
let r = await A.rpc(g, 'legacy_submit', { p_data: { ep, name: '舊勇者', gold: 50, wins: 3, bag: [{ u: 1, k: 'g_sword1', e: 2 }], eq: {} } })
const sub = r.status === 200 && r.body.ok === true
const claims = (await A.db.query('select * from public.legacy_claims order by id')).rows
const snap = async () => JSON.stringify([(await A.db.query('select user_id, data, rev, updated_at from public.saves order by user_id')).rows, (await A.db.query(`select k, v from public.game_config order by k`)).rows, (await A.db.query('select id, role, banned, name, guest from public.profiles order by id')).rows,
    (await A.db.query('select count(*) c from public.mails')).rows, (await A.db.query('select * from public.asset_log order by id')).rows, (await A.db.query(`select * from public.audit_log where action <> 'legacy_archive' order by id`)).rows])
const before = await snap()
await A.db.exec(patch); await A.db.exec(patch); await A.refresh()
const B = await boot({ sql: [S, L, LB] })
const CR = String.fromCharCode(13), a = await sig(A.db), b = await sig(B.db), ma = new Map(a.map((x) => [x.k, x.v.split(CR).join('')])), mb = new Map(b.map((x) => [x.k, x.v.split(CR).join('')]))
const diff = [...new Set([...ma.keys(), ...mb.keys()])].filter((k) => ma.get(k) !== mb.get(k))
const kept = (await snap()) === before
const arch = (await A.db.query(`select target, detail from public.audit_log where action = 'legacy_archive' order by id`)).rows
const archived = claims.length > 0 && arch.length === claims.length && arch.every((x, i) => x.target === claims[i].user_id && x.detail.id === Number(claims[i].id) && JSON.stringify(x.detail.data) === JSON.stringify(claims[i].data))
// 更新後：照常開遊戲、出征、結算
r = await A.rpc(u, 'account_bootstrap', {}); const boot1 = r.status === 200 && !('legacy' in r.body) && r.body.data && r.body.data.gold === 77
r = await A.rpc(u, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }); const run = r.body.run
await A.db.query(`update public.runs set started_at = started_at - interval '700 seconds', loot = '[["g_sword1",1,0]]'::jsonb, lords = 1`)
const sv = (await A.db.query('select rev from public.saves where user_id = $1', [u])).rows[0]
r = await A.rpc(u, 'run_settle', { p_run: run, p_rev: sv.rev, p_t: 660, p_gold: 100, p_kills: 100, p_won: true, p_hp50: false, p_king: true, p_first: true })
const live = r.status === 200 && r.body.ok === true
const gb = (await A.rpc(g, 'account_bootstrap', {})).status === 200
const same = !diff.length
console.log(`patch-v1.0.6-cleanup.sql ${(patch.length / 1024).toFixed(1)} KB；移除 ${want.length} 個函式與 legacy_claims；變更的函式：${changed.map((x) => x.name).join('、')}`)
console.log(`${ref}＋更新檔（執行兩次） vs 整份新版：${same ? '完全相同 ✓' : '不同 ✗'}；存檔／設定／帳號／郵件／資產履歷${kept ? '沒有變動 ✓' : '被改動 ✗'}；申請封存 ${arch.length}/${claims.length}${archived ? ' ✓' : ' ✗'}；開遊戲${boot1 && gb ? ' ✓' : ' ✗'}；出征結算${live ? ' ✓' : ' ✗ ' + JSON.stringify(r.body)}；演練前送出申請${sub ? ' ✓' : ' ✗'}`)
if (!same) { console.log('不同的項目：', diff.join('、')); const k = diff[0], x = ma.get(k) || '', y = mb.get(k) || ''; let i = 0; while (x[i] === y[i]) i++; console.log(k, JSON.stringify(x.slice(Math.max(0, i - 60), i + 120)), JSON.stringify(y.slice(Math.max(0, i - 60), i + 120))) }
process.exit(same && kept && archived && live && boot1 && gb && sub ? 0 : 1)
