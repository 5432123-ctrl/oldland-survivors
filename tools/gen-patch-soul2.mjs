// 資料庫更新檔：招魂第二輪——完整移除狩獵魂魄（_tf_drop／_tf_mob 刪除、_run_drop 不再擲魂魄、_run_finish 丟掉場次裡殘留的 tc_*）、
//   魂魄資產依站別隔離（tf_unlocks／soul_bank 主鍵加 env；現有資料全部算 Beta）、GM 營運發放 gm_soul_give。
//   node tools/gen-patch-soul2.mjs [線上目前的版本 commit=6b3db1c]  →  supabase/patch-soul2.sql、supabase/patch-soul2-rollback.sql
// PGlite 演練：線上版本＋更新檔（兩次）＝ 整份新版 schema.sql；既有的 Beta 魂魄在 Beta 仍然看得到、數量不變，在正式站看不到；
// 還原檔（兩次）回到線上版本的函式與主鍵（soul_bank.env 欄位保留）
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const root = new URL('..', import.meta.url), ref = process.argv[2] || '6b3db1c'
const read = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
const show = (f) => execSync(`git show ${ref}:${f}`, { encoding: 'utf8', cwd: root, maxBuffer: 1 << 26 }).replace(/\r\n/g, '\n')
const S = read('supabase/schema.sql'), L = read('supabase/loot.sql'), LB = read('supabase/loot-beta.sql'), O = show('supabase/schema.sql'), OL = show('supabase/loot.sql'), OLB = show('supabase/loot-beta.sql')
const fns = (src) => { const m = new Map(), re = /^create or replace function public\.(\w+)\(/gm; let x
    while ((x = re.exec(src))) { const e = src.indexOf('$$;', src.indexOf('$$', x.index) + 2); m.set(x[1], src.slice(x.index, e + 3)) }
    return m }
const oldF = fns(O), newF = fns(S)
const changed = [...newF.keys()].filter((k) => oldF.has(k) && oldF.get(k) !== newF.get(k)).sort(), added = [...newF.keys()].filter((k) => !oldF.has(k)).sort(), removed = [...oldF.keys()].filter((k) => !newF.has(k)).sort()
const OUT = ['_run_drop', '_run_finish'] // 招魂段落外面被改到的
const SEC = ['_soul_bank', '_soul_give', '_soul_migrate', '_soul_un', 'gm_tf_stats', 'gm_tf_user', 'soul_fuse', 'soul_op', 'soul_summon', 'tf_run_start'] // 段落裡被改到的（隨段落一起更新）
if (changed.join() !== [...OUT, ...SEC].sort().join() || added.join() !== '_soul_env,gm_soul_give' || removed.join() !== '_tf_drop,_tf_mob') throw new Error(`函式變動和預期不同：新增 ${added} 變更 ${changed} 刪除 ${removed}`)
if (L !== OL) throw new Error('loot.sql 不應該變動（正式設定不含魂魄；測試設定在 loot-beta.sql）')
const at = S.indexOf('-- ───────────────────────── 招魂・魂魄・融合・收藏')
if (at < 0 || S.slice(0, 2000) !== O.slice(0, 2000)) throw new Error('找不到招魂段落')
const sec = S.slice(at).trimEnd()
// 正式資料庫開著 pg_safeupdate：沒有 where 的 update／delete 會被拒絕
for (const [k, src] of [...OUT.map((k) => [k, newF.get(k)]), ['招魂段落', sec]]) for (const m of src.matchAll(/\b(update\s+public\.\w+[^;]*?|delete\s+from\s+public\.\w+[^;]*?);/gis)) if (!/\bwhere\b/i.test(m[1])) throw new Error(`${k} 有沒帶 where 的 update／delete：${m[1].slice(0, 80)}`)
const patch = `-- OLDLAND Survivors 資料庫更新：招魂第二輪（移除狩獵魂魄、魂魄資產站別隔離、GM 營運發放）。由 tools/gen-patch-soul2.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）；接著執行 supabase/loot-beta.sql（測試玩家／GM 的設定：拿掉 tf.drop 與各副本的 tc）。
-- 1. 狩獵魂魄完整移除：_run_drop 不再擲魂魄（回傳的 tc 固定是空陣列）；_run_finish 把更新當下進行中場次裡殘留的 tc_* 丟掉（不進背包、不寄信、不入庫），結算不再回傳 souls；刪除 _tf_drop／_tf_mob。
-- 2. 站別隔離：tf_unlocks／soul_bank 的主鍵加上 env（prod｜beta）。到這一版為止魂魄只在 Beta 開放過，現有資料全部標成 beta；之後所有讀寫只看目前這一站（_soul_env）。
-- 3. GM 營運發放：gm_soul_give(玩家, 魂魄, 1～20, 原因)，發到 GM 操作的那一站，寫 tf_log（ev = gm）與 audit_log。
-- 正式站的開關仍是 off、正式設定（loot）沒有魂魄：一般玩家的存檔、信件、場次與掉落完全不受影響。回退：supabase/patch-soul2-rollback.sql。
begin;
${OUT.map((k) => newF.get(k)).join('\n\n')}

${sec}
commit;
`
const rollback = `-- OLDLAND Survivors 資料庫還原：把招魂第二輪還原成 ${ref} 的版本。由 tools/gen-patch-soul2.mjs 產生，請勿手動修改。可重複執行；之後要再執行 ${ref} 的 loot-beta.sql。
-- 主鍵還原成 (user_id, form)。soul_bank.env 欄位保留。如果同一個帳號的同一個魂魄在兩站都有紀錄，主鍵無法還原——整個還原會中止（什麼都不改），要先人工決定怎麼合併。
begin;
do $$
begin
    if exists (select 1 from public.tf_unlocks group by user_id, form having count(*) > 1) or exists (select 1 from public.soul_bank group by user_id, form having count(*) > 1) then
        raise exception 'tf_unlocks／soul_bank 有同一個帳號在兩站都持有的魂魄，主鍵無法還原成 (user_id, form)';
    end if;
    if exists (select 1 from pg_catalog.pg_constraint k join pg_catalog.pg_attribute a on a.attrelid = k.conrelid and a.attnum = any (k.conkey)
               where k.conrelid = 'public.tf_unlocks'::regclass and k.contype = 'p' and a.attname = 'env') then
        alter table public.tf_unlocks drop constraint tf_unlocks_pkey;
        alter table public.tf_unlocks add primary key (user_id, form);
        alter table public.tf_unlocks alter column env drop default, alter column env drop not null;
    end if;
    if exists (select 1 from pg_catalog.pg_constraint k join pg_catalog.pg_attribute a on a.attrelid = k.conrelid and a.attnum = any (k.conkey)
               where k.conrelid = 'public.soul_bank'::regclass and k.contype = 'p' and a.attname = 'env') then
        alter table public.soul_bank drop constraint soul_bank_pkey;
        alter table public.soul_bank add primary key (user_id, form);
    end if;
end $$;
${removed.map((k) => oldF.get(k)).join('\n\n')}

${[...OUT, ...SEC].map((k) => oldF.get(k)).join('\n\n')}

drop function if exists public.gm_soul_give(uuid, text, integer, text);
drop function if exists public._soul_env();
revoke execute on function public._tf_mob(jsonb, jsonb), public._tf_drop(uuid, public.runs, jsonb, jsonb, text, integer) from public, anon, authenticated;
commit;
`
fs.writeFileSync(new URL('supabase/patch-soul2.sql', root), patch)
fs.writeFileSync(new URL('supabase/patch-soul2-rollback.sql', root), rollback)
const CR = String.fromCharCode(13)
const sig = async (db) => new Map([...(await db.query(`select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' k, pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '') v from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f' order by 1`)).rows,
    ...(await db.query(`select 'cfg:' || k k, case when k = 'spec' then 'random' else v::text end v from public.game_config order by k`)).rows,
    ...(await db.query(`select 'col:' || table_name || '.' || column_name k, data_type || coalesce(column_default, '') || is_nullable v from information_schema.columns where table_schema = 'public' order by 1`)).rows,
    ...(await db.query(`select 'acl:' || c.relname k, coalesce(c.relacl::text, '') || c.relrowsecurity v from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' order by 1`)).rows,
    ...(await db.query(`select 'idx:' || indexname k, indexdef v from pg_indexes where schemaname = 'public' order by 1`)).rows].map((x) => [x.k, String(x.v).split(CR).join('').replace(/\{([^{}]*=[^{}]*)\}/g, (m, g) => '{' + g.split(',').sort().join(',') + '}')]))
const diff = (a, b) => [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k))
const BETA = 'beta.122.1', PROD = 'prod.122.1'
const J = (x) => JSON.stringify(x)
const A = await boot({ sql: [O, OL, OLB] })
// 一般玩家（正式站）：存檔、信件、進行中的場次
const u = await A.user('p@example.com'); await A.rpc(u, 'account_bootstrap', {})
await A.rpc(u, 'save_put', { p_data: { gold: 77, cls: 'knight', bag: Array(48).fill(null), eq: {} }, p_rev: 0 })
await A.db.query(`insert into public.mails (user_id, sender, title, body, items) values ($1, 'GM', '補償', '', '[{"k":"gold","n":5}]')`, [u])
const run = (await A.rpc(u, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' })).body.run
// 測試玩家（Beta）：已經收服 3 個（其中一個 env 是空的舊資料）、魂魄庫 2 種；還有一場進行中、戰利品裡已經記了魂魄的場次
const t = await A.user('t@example.com'); await A.rpc(t, 'account_bootstrap', {}); await A.db.query(`update public.profiles set role = 'tester', name = 'tt' where id = $1`, [t])
await A.db.query(`insert into public.saves (user_id, data, rev) values ($1, $2, 1) on conflict (user_id) do update set data = excluded.data, rev = 1`, [t, J({ gold: 9000, cls: 'knight', uid: 20, bag: Array(48).fill(null), eq: {} })])
await A.db.query(`insert into public.tf_unlocks (user_id, form, env) values ($1, 'slime', 'beta'), ($1, 'lich', 'beta'), ($1, 'rabbit', null)`, [t])
await A.db.query(`insert into public.soul_bank (user_id, form, n) values ($1, 'slime', 5), ($1, 'goblin', 2)`, [t])
const trun = (await A.rpc(t, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }, BETA)).body.run
await A.db.query(`update public.runs set loot = '[["tc_gking",1,0],["tc_slime",1,0]]'::jsonb, started_at = now() - interval '400 seconds' where id = $1`, [trun])
const snap = async () => J([(await A.db.query('select user_id, data, rev, updated_at from public.saves where user_id <> $1 order by user_id', [t])).rows,
    (await A.db.query('select id, user_id, sender, title, body, items, created_at, read_at, claimed_at, deleted_at from public.mails order by id')).rows,
    (await A.db.query('select id, role, banned, name from public.profiles order by id')).rows,
    (await A.db.query('select id, user_id, dungeon, diff, started_at, loot, stones, elites, kings, lords, settled_at, outcome from public.runs where user_id <> $1 order by id', [t])).rows])
const assets = async () => J([(await A.db.query(`select form from public.tf_unlocks where user_id = $1 order by form`, [t])).rows.map((x) => x.form), (await A.db.query(`select form, n from public.soul_bank where user_id = $1 order by form`, [t])).rows])
const s0 = await snap(), a0 = await assets(), sigOld = await sig(A.db)
const before = (await A.rpc(t, 'tf_state', {}, BETA)).body
await A.db.exec(patch); await A.db.exec(patch); await A.db.exec(LB); await A.refresh()
const B = await boot({ sql: [S, L, LB] }), d1 = diff(await sig(A.db), await sig(B.db)), k1 = (await snap()) === s0
// 既有的 Beta 魂魄：數量不變、全部標成 beta；Beta 看得到、正式站看不到
const envs = (await A.db.query(`select (select count(*)::int from public.tf_unlocks where env <> 'beta') + (select count(*)::int from public.soul_bank where env <> 'beta') c`)).rows[0].c
const after = (await A.rpc(t, 'tf_state', {}, BETA)).body
const keepOk = (await assets()) === a0 && envs === 0 && J(after.un.slice().sort()) === J(before.un.slice().sort()) && J(after.bank) === J(before.bank) && after.un.length === 3 && after.bank.slime === 5 && after.bank.goblin === 2
// 正式站：開關關著 → 功能關閉；暫時打開開關並給正式設定魂魄，Beta 的魂魄在正式站還是不存在
const pr = (await A.rpc(u, 'tf_state', {}, PROD)).body, ps = (await A.rpc(u, 'soul_summon', { p_kind: 'n', p_n: 1, p_rev: 1, p_key: 'k-00000001' }, PROD)).body, gs = (await A.rpc(u, 'gm_soul_give', { p_user: t, p_form: 'slime', p_n: 1, p_reason: 'test' }, BETA)).status
const off = pr && pr.ok === true && pr.on === false && ps && ps.reason === 'off' && gs >= 400 && (await snap()) === s0
await A.db.query(`update public.game_config set v = jsonb_set(v, '{on,prod}', '"all"') where k = 'tf'`)
await A.db.query(`update public.game_config set v = v || jsonb_build_object('tf', (select g.v -> 'tf' from public.game_config g where g.k = 'loot_beta')) where k = 'loot'`)
await A.refresh()
const tp = (await A.rpc(t, 'tf_state', {}, PROD)).body, iso = tp && tp.on === true && tp.un.length === 0 && Object.keys(tp.bank).length === 0
await A.db.query(`update public.game_config set v = jsonb_set(v, '{on,prod}', '"off"') where k = 'tf'`)
await A.db.query(`update public.game_config set v = v - 'tf' where k = 'loot'`)
await A.refresh()
// 進行中的場次：一般玩家照舊（沒有魂魄）；測試玩家殘留的 tc_* 結算時被丟掉——不進背包、不寄信、不入庫
await A.db.query(`update public.runs set started_at = now() - interval '400 seconds' where id = $1`, [run])
const old = (await A.rpc(u, 'run_drop', { p_run: run, p_src: 'lord' }, PROD)).body, oldOk = old && old.ok === true && Array.isArray(old.tc) && old.tc.length === 0 && !!old.board
const m0 = (await A.db.query(`select count(*)::int c from public.mails where user_id = $1`, [t])).rows[0].c
const st = (await A.rpc(t, 'run_settle', { p_run: trun, p_gold: 0, p_won: false, p_first: false, p_kills: 0, p_rev: 1 }, BETA)).body
const sd = (await A.db.query(`select data from public.saves where user_id = $1`, [t])).rows[0].data, m1 = (await A.db.query(`select count(*)::int c from public.mails where user_id = $1`, [t])).rows[0].c
const dropOk = st && st.ok !== false && !J(st).includes('tc_') && !J(sd).includes('tc_') && m1 === m0 && (await assets()) === a0
await A.db.exec(rollback); await A.db.exec(rollback); await A.refresh()
const keep = /^col:soul_bank[.]env$|^cfg:loot_beta$/
const d2 = diff(await sig(A.db), sigOld).filter((k) => !keep.test(k))
const back = (await A.rpc(t, 'tf_state', {}, BETA)).body, backOk = back && back.un.length === 3 && back.bank.slime === 5
console.log(`patch-soul2.sql ${(patch.length / 1024).toFixed(1)} KB、patch-soul2-rollback.sql ${(rollback.length / 1024).toFixed(1)} KB；新增 ${added}；變更 ${changed}；移除 ${removed}`)
console.log(`1. ${ref}＋更新檔（兩次） vs 新版 schema：${d1.length ? '不同 ✗ ' + d1.join('、') : '完全相同 ✓'}；一般玩家的存檔、信件、場次${k1 ? '沒變 ✓' : '被改動 ✗'}；正式站${off ? '功能關閉、一般玩家呼叫 gm_soul_give 被拒 ✓' : '異常 ✗ ' + J([pr, ps, gs])}`)
console.log(`2. 既有的 Beta 魂魄：${keepOk ? '收服 3 個、魂魄庫 slime 5／goblin 2 數量不變，全部標成 beta，Beta 看得到 ✓' : '異常 ✗ ' + J([before, after, envs])}；正式站（暫時打開開關）${iso ? '看不到 ✓' : '看得到 ✗ ' + J(tp)}`)
console.log(`3. 進行中的場次：一般玩家${oldOk ? '照舊、tc 是空陣列 ✓' : '異常 ✗ ' + J(old)}；殘留的 tc_* 結算時${dropOk ? '被丟掉（不進背包、不寄信、不入庫）✓' : '異常 ✗ ' + J(st)}`)
console.log(`4. 還原檔（兩次） vs ${ref}：${d2.length ? '不同 ✗ ' + d2.join('、') : '完全相同 ✓（soul_bank.env 欄位保留）'}；還原後魂魄${backOk ? '還在 ✓' : '異常 ✗ ' + J(back)}`)
process.exit(!d1.length && !d2.length && k1 && off && keepOk && iso && oldOk && dropOk && backOk ? 0 : 1)
